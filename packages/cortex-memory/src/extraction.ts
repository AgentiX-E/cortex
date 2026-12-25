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
type ExtractionProposer = (text: string) => Promise<ProposalResult>;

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
type ExtractionTuning = {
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
  /**
   * What the renderer prints when a turn has atoms: the atoms **instead of** the body (`replace`, the
   * default every archived extraction artifact was produced under), or the body **followed by** its atoms
   * (`append`, `PREREGISTRATION-EXTRACTION-V3.md`).
   *
   * `append` keeps every name and number the body carried and adds the atoms as a visible index, so its
   * mechanism can only be attention rather than coverage -- which is the difference the two earlier
   * registrations could not separate. It is an option on the pipeline rather than a second renderer so the
   * census, the memo, the four gates and the erasure surface stay one object.
   */
  readonly printing?: 'replace' | 'append';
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

/**
 * How much of a turn's named content the atoms kept.
 *
 * `share` is `null` rather than `1` when no turn carried a name: a pipeline that replaced no name-bearing
 * sentence has no opinion about retention, and `1` would read as "kept everything" -- the same reason
 * `verbatimShare` is `null` rather than `0` when no atom was published.
 */
type EntityRetention = {
  /** Distinct name-bearing tokens across the turns that were replaced, case-folded. */
  readonly tokens: number;
  /** Of those, the ones whose token appears in the atoms that replaced their turn. */
  readonly retained: number;
  /** `retained / tokens`, or `null` when no replaced turn carried a name. */
  readonly share: number | null;
};

/** What this pipeline did, in the shape the other stages' censuses use: counts beside calls. */
export type ExtractionCensus = {
  /** The question this pipeline asked (`triage-proposer/v4`, `extraction-proposer/v1`, ...). */
  readonly promptVersion: string;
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
  /**
   * Of the named things in the turns this pipeline replaced, how many survived into the atoms.
   *
   * ## Why this exists, given a guard that passed
   *
   * `D1` asks whether an atom is a **slice** of its turn, and the registration read 7.1% -- maximally distant
   * from a slice -- while the arm lost 15 points of accuracy. An atom that paraphrases is far from a slice and
   * can still be wrong, and the thing a paraphrase drops is the name: question `51a45a95` asks where a coupon
   * was redeemed, the evidence says `Target sends exclusive coupons ... to Target's email subscribers`, and the
   * atom kept the act and dropped the store. Verbatim share cannot see that, by construction.
   *
   * So this is the other quantity, defined **before** the next dispatch rather than after the number it would
   * have caught: of the proper names in a turn, how many appear in the atoms that replaced it. `MEASURE-
   * ENTITY-RETENTION.md` is the registration; the counts here are what a reading is computed from.
   */
  readonly entityRetention: EntityRetention;
  /** Atoms the projection refused, by cause. */
  readonly refused: { readonly empty: number; readonly unattested: number };
  readonly cache: ExtractionStats;
};

export class ExtractionPipeline {
  readonly #propose: ExtractionProposer;
  readonly #cache: ExtractionCache;
  readonly #version: string;
  readonly #concurrency: number;
  readonly #printing: 'replace' | 'append';
  #turns = 0;
  #calls = 0;
  #providerFailed = 0;
  #malformed = 0;
  #withoutAtoms = 0;
  #atoms = 0;
  #verbatim = 0;
  #refusedEmpty = 0;
  #refusedUnattested = 0;
  #entityTokens = 0;
  #entityRetained = 0;
  readonly #inFlight = new Map<string, Promise<readonly Atom[] | undefined>>();

  constructor(options: ExtractionOptions) {
    this.#propose = options.propose;
    this.#version = options.promptVersion ?? PROPOSER_PROMPT_VERSION;
    this.#concurrency = Math.max(1, Math.trunc(options.concurrency ?? DEFAULT_CONCURRENCY));
    this.#printing = options.printing ?? 'replace';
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

    // One call per sentence, including across concurrent renders.
    //
    // ## The defect this closes, and how it was found
    //
    // `render` de-duplicates within one call, so a single prompt never asks about the same sentence twice. It
    // cannot see a second render: the arm builds ONE pipeline and hands it to one instance per worker, so two
    // workers asking about the same wording at the same time both miss the memo, both call the proposer, and
    // both put a reply in the cache -- and a model at temperature 0 still returns two different sentences for
    // the same input often enough to matter. The prompt a question is shown then depends on which worker
    // answered first, which is the one thing a paired measurement cannot tolerate.
    //
    // `48723144975` is the run that showed it: the artifact passed every audit and failed repeat identity on
    // **two** of 150 questions, each sent two different prompts across the four passes. The share is small and
    // the consequence is not -- a prompt that moves between repetitions is a repetition that measured a
    // different experiment.
    //
    // The promise is the memo entry rather than the result, which is also why this is cheaper: the second
    // caller waits for the first call instead of paying for a second one.
    const running = this.#inFlight.get(body);
    if (running !== undefined) return running;

    const pending = this.#extract(body).finally(() => {
      this.#inFlight.delete(body);
    });
    this.#inFlight.set(body, pending);
    return pending;
  }

  /** The proposer round trip for one body, and the only place `calls` is incremented. */
  async #extract(body: string): Promise<readonly Atom[] | undefined> {
    this.#calls += 1;
    let result: ProposalResult;
    try {
      result = await this.#propose(body);
    } catch {
      // A throw is a caller's proposer misbehaving rather than a fact about the sentence, and it is still
      // counted as such -- but it is cached as "print the turn", for the reason the block below records: a
      // second pass that gets a different answer prints a different prompt, and a prompt that moves between
      // repetitions voids the pairing this arm exists to produce.
      this.#providerFailed += 1;
      this.#cache.put(body, this.#version, []);
      return undefined;
    }

    if (!result.ok) {
      if (result.failure.reason === 'provider-error' || result.failure.reason === 'malformed') {
        if (result.failure.reason === 'provider-error') this.#providerFailed += 1;
        else this.#malformed += 1;
        // Cached as "print the turn", and the reversal is deliberate.
        //
        // ## Why a failure is now a decision rather than a non-event
        //
        // The first version left a provider error uncached, on the argument that it is a statement about the
        // network rather than about the sentence, so a later ask should try again. That is right for a product
        // and wrong for a measurement: `48725554115` re-asked a sentence that had failed, got atoms the second
        // time, and printed a **different prompt** for question `8464fc84` in three of its four passes. A prompt
        // that moves between repetitions is a repetition that measured a different experiment, which is the one
        // thing a paired delta cannot survive -- and it was one question in 150, so nothing else in the artifact
        // could have noticed.
        //
        // What is not cached is the **counting**: `failed.provider` still reports this sentence as one the
        // provider failed on, so a run that restarted the pipeline on a bad network is visible in the census
        // rather than laundered into a mechanism that "chose" to print turns.
        this.#cache.put(body, this.#version, []);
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
    this.#countRetention(body, projected.atoms);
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
      const printed = list.map((atom) => atom.text).join(' ');
      // `replace` is the historical rendering byte for byte; `append` keeps the body and puts the atoms on
      // their own line behind a label the reader can tell apart from what the speaker said. The head stays
      // on both, for the reason above: on the capped routes `TR` answers with the dateline.
      const content =
        this.#printing === 'append'
          ? `${entry.head}${entry.body}\nFacts: ${printed}`
          : `${entry.head}${printed}`;
      return { ...turn, content };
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

  /**
   * Add one replaced turn's names, and how many of them the atoms still carry.
   *
   * Counted per **distinct body** rather than per printed turn, because `atomsFor` is the only place that knows
   * a body was newly replaced: a memo hit returns text that was already counted, and counting it again would
   * make the share weight the repetitions rather than the corpus -- the same reason `atoms` is incremented on
   * the fresh path only.
   */
  #countRetention(body: string, atoms: readonly Atom[]): void {
    const names = namesIn(body);
    if (names.size === 0) return;
    this.#entityTokens += names.size;
    const printed = tokensOf(atoms.map((atom) => atom.text).join(' '));
    for (const name of names) if (printed.has(name)) this.#entityRetained += 1;
  }

  census(): ExtractionCensus {
    return {
      // Which question was asked, reported from the object that keyed its own memo on it. It is here rather
      // than only on the artifact's configuration line because the two can disagree: `run-ablation.ts`
      // builds the proposer and the pipeline in one function that no test can call, so a label naming one
      // question and a pipeline answering another would be invisible to every gate and visible only to a
      // reader comparing the accuracy with the prompt nobody sent. `assertExtractionReached` refuses that
      // pair instead, and this field is what it reads.
      promptVersion: this.#version,
      turns: this.#turns,
      calls: this.#calls,
      failed: { provider: this.#providerFailed, malformed: this.#malformed },
      withoutAtoms: this.#withoutAtoms,
      atoms: this.#atoms,
      verbatim: this.#verbatim,
      verbatimShare: this.#atoms === 0 ? null : this.#verbatim / this.#atoms,
      entityRetention: {
        tokens: this.#entityTokens,
        retained: this.#entityRetained,
        share: this.#entityTokens === 0 ? null : this.#entityRetained / this.#entityTokens,
      },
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
/**
 * The named things in a sentence: the tokens a paraphrase can drop without anything else noticing.
 *
 * ## The rule, and why it is deliberately narrow
 *
 * A token is a **name** when it starts with a capital and is **not the first token of its sentence**, or when
 * it carries a digit. Three exclusions, each of which is the conservative direction:
 *
 *   - **sentence-initial capitals are grammar, not names.** `Target sends ...` would be counted on a rule that
 *     only looked at the capital; `Thank you` and `My sister` would be counted with it. The cost is that a name
 *     mentioned exactly once, at the start of its only sentence, is invisible -- and the exhibit this guard was
 *     written for mentions its name twice, the second time mid-sentence, so the cost is paid where it is cheap
 *     and avoided where it would produce noise.
 *   - **pronouns and function words are not names** even mid-sentence: they are capitalized only by position or
 *     by the speaker's habit, and a token like `I` would otherwise count in every turn.
 *   - **a possessive is its noun**: `Target's` folds to `target`, because the atom that keeps the store and
 *     drops the apostrophe has kept the thing the question asked about.
 *
 * Numerals are included wherever they appear, because a date, a count and an amount are the entities `TR`,
 * `IE` and `KU` questions actually ask for, and a rewrite that rounds `1,250` to `about 1,200` is exactly the
 * loss this reading is built to see.
 */
function namesIn(text: string): Set<string> {
  const names = new Set<string>();
  let sentenceStart = true;
  for (const raw of text.split(/(\s+)/)) {
    const token = raw.trim();
    if (token === '') continue;
    const sentenceEnds = /[.!?]$/.test(token);
    const first = sentenceStart;
    sentenceStart = sentenceEnds;
    if (/\d/.test(token)) {
      // The numeric core: `$5`, `1,250`, `12th` and `2023/05/20` each reduce to their digits and separators.
      // No emptiness test, because a token that reached this line carries a digit and the two strips only
      // remove characters that are not one -- a guard here would be a branch nothing can take, and an
      // unreachable branch is a claim coverage cannot check.
      names.add(trimNonNumericSuffix(token.replace(/^[^\d]+/, '')).toLowerCase());
      continue;
    }
    if (!/^[A-Z]/.test(token)) continue;
    if (first) continue;
    const word = fold(token);
    if (word !== undefined) names.add(word);
  }
  return names;
}

/** Every word of a text, folded for comparison. The atoms are fragments, so position says nothing here. */
function tokensOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.split(/[^\p{L}\p{N}]+/u)) {
    const token = raw.trim();
    if (token === '') continue;
    const word = fold(token);
    if (word !== undefined) out.add(word);
  }
  return out;
}

/** Drop everything after the last digit, comma or period without a trailing backtracking regex. */
function trimNonNumericSuffix(token: string): string {
  let end = token.length;
  while (end > 0) {
    const character = token[end - 1] as string;
    const digit = character >= '0' && character <= '9';
    if (digit || character === ',' || character === '.') break;
    end -= 1;
  }
  return token.slice(0, end);
}

/** Drop trailing punctuation that is not a letter, digit, apostrophe or dash. */
function trimNonNameSuffix(token: string): string {
  let end = token.length;
  while (end > 0 && !/^[\p{L}\p{N}'’-]$/u.test(token[end - 1] as string)) end -= 1;
  return token.slice(0, end);
}

/** A token as the key it is counted under, or `undefined` when it is not a name at all. */
function fold(token: string): string | undefined {
  // Trailing punctuation belongs to the sentence, and a possessive belongs to its noun.
  const bare = trimNonNameSuffix(token.replace(/['’]s$/i, ''));
  if (bare.length < 2) return undefined;
  const word = bare.toLowerCase();
  return FUNCTION_WORDS.has(word) ? undefined : word;
}

/**
 * Words a capital does not make a name: pronouns, determiners, auxiliaries, common sentence openers.
 *
 * Closed and short on purpose. It is not a vocabulary of English -- it is the list of tokens that would
 * otherwise be counted in almost every turn, and a longer list would start excluding the names the reading
 * exists to count (`Hope`, `Grace` and `Mark` are names; `Hope` is also a sentence opener, and the rule that
 * keeps it out is the sentence-initial one rather than this list).
 */
const FUNCTION_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'but',
  'or',
  'so',
  'if',
  'then',
  'than',
  'that',
  'this',
  'these',
  'those',
  'i',
  'me',
  'my',
  'mine',
  'we',
  'us',
  'our',
  'ours',
  'you',
  'your',
  'yours',
  'he',
  'him',
  'his',
  'she',
  'her',
  'hers',
  'it',
  'its',
  'they',
  'them',
  'their',
  'theirs',
  'who',
  'whom',
  'whose',
  'what',
  'when',
  'where',
  'why',
  'how',
  'which',
  'there',
  'here',
  'not',
  'no',
  'yes',
  'do',
  'does',
  'did',
  'done',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'have',
  'has',
  'had',
  'can',
  'could',
  'should',
  'would',
  'will',
  'shall',
  'may',
  'might',
  'must',
  'just',
  'also',
  'very',
  'really',
  'still',
  'even',
  'only',
  'well',
  'okay',
  'ok',
  'oh',
  'hi',
  'hello',
  'hey',
  'thanks',
  'thank',
  'please',
  'sorry',
  'sure',
  'actually',
  'anyway',
  'because',
  'since',
  'while',
  'after',
  'before',
  'during',
  'about',
  'from',
  'with',
  'without',
  'into',
  'onto',
  'over',
  'under',
  'between',
  'again',
  'now',
  'today',
  'tomorrow',
  'yesterday',
  'totally',
  'definitely',
  'maybe',
  'perhaps',
  'however',
  'although',
  'though',
  'instead',
  'otherwise',
]);

function splitHead(content: string): { readonly head: string; readonly body: string } {
  const match = /^(\[[^\]]{0,64}\]\s+[A-Za-z][\w-]{0,23}:\s*)/.exec(content);
  if (match === null) return { head: '', body: content };
  const head = match[1] as string;
  return { head, body: content.slice(head.length) };
}
