/**
 * An extraction session: what a model proposed, what the corpus proves, and who may say it is over.
 *
 * ## The four places a pipeline lies to itself, and why they are one module
 *
 * Every one of them looks like success at the moment it happens, and none of them can be caught by
 * reading the output afterwards:
 *
 * | the lie | what it looks like | what this module does |
 * | --- | --- | --- |
 * | a fact whose citation does not resolve | a fact with a source | `verifyCitation` resolves span and quote, or holds the fact |
 * | state kept in a variable that the loop mutates | a session that is "in progress" | `stateOf` folds the log, and the log is the only state |
 * | the extractor declares the work finished | a completion signal | `canClose` takes the derived state and nothing else |
 * | a tool schema with a `done` parameter | a tool the model can use to finish | `admitTool` refuses the schema before it is exposed |
 *
 * They are one module because they are one claim: **the model's word is not evidence**. The citation
 * is evidence only if the corpus resolves it; the state is evidence only if a fold produces it; the
 * end of the work is evidence only if the evaluation that this code performs says so. Split into four
 * modules, each would be optional at its own call site, and the pipeline that skipped one would still
 * return answers that look the same.
 *
 * ## State is a fold, and a fold has an order
 *
 * `stateOf` is a pure function of the log, and the log is a hash chain: `sequence` counts from one,
 * `previous` names the digest before, and the whole entry is signed by its own digest. A log that was
 * rewritten does not fold into a different state -- it does not fold at all, because `verifyJournal`
 * refuses first. That distinction matters: a state derived from a doctored log would look like a
 * different opinion, and an opinion can be argued with. A broken chain is not an opinion.
 *
 * ## Admission is monotone, and a bad re-proposal cannot undo a good fact
 *
 * The obvious fold is "the last verdict for a key wins", and it is wrong in one direction that a
 * caller can reach: propose a fact, get it admitted, then propose the same fact badly. Under
 * last-wins the fact is now held, `canClose` returns false, and the session cannot be closed by a
 * model that simply keeps proposing garbage. So a fact stands from the first admission, and a later
 * hold on an admitted key is counted as `superseded` rather than reopening it. The reverse asymmetry
 * is deliberate: a question stays open for the reason it *last* failed, because that is the reason a
 * reader has to repair. There is no retraction here -- retiring a fact is a different capability and
 * a different contract, not a side effect of proposing over it.
 *
 * ## Why the corpus fingerprint is on every entry
 *
 * A fact admitted against a corpus is a fact about *that* corpus. When the corpus changes -- a span
 * re-uploaded, a quote corrected -- the fact does not become false, it becomes unverifiable, and the
 * difference has to be visible. So `recordFact` refuses to extend a journal with a second corpus
 * (`corpus-moved`), and `verifyCitations` refuses to re-audit an entry whose corpus is not the one it
 * was admitted against. A single mutable corpus with facts accumulated across its versions is how a
 * citation report reads 100% while half the citations point at text nobody can find.
 *
 * ## What is not here
 *
 * No clock: an entry carries no timestamp, because a fold that depends on wall time produces a
 * different state on two machines. Ordering is the log's, which is what the extraction loop actually
 * has. No model, no network, no store -- the layer's independence check refuses all three, and the
 * corpus is an argument like every other input.
 */

import { hexOf, sha256OfBytes, utf8Of } from '../cache/sha256.js';
import { canonicalJson } from './canonical.js';
import { GENESIS, type LedgerVerdict } from './contract.js';
import { codePointCompare } from './terms.js';

/** A span of text a citation may point at. */
export type Span = {
  readonly id: string;
  readonly text: string;
};

/** The corpus, and a digest over it so an entry can name what it was checked against. */
export type Corpus = {
  readonly spans: readonly Span[];
  readonly fingerprint: string;
};

/** Why a declaration is not a corpus. */
export type CorpusProblemKind =
  'not-a-list' | 'not-a-record' | 'empty-span-id' | 'duplicate-span' | 'empty-span-text';

/** One problem with the declaration, at the path where the caller can fix it. */
export type CorpusProblem = {
  readonly path: string;
  readonly problem: CorpusProblemKind;
  readonly detail: string;
};

/** Either a corpus, or every problem that stopped it. */
export type CorpusReading =
  | { readonly ok: true; readonly corpus: Corpus }
  | { readonly ok: false; readonly problems: readonly CorpusProblem[] };

/** A citation: which span, which text in it, and optionally where. */
export type Citation = {
  readonly span: string;
  readonly quote: string;
  readonly offset?: number;
};

/** Why a citation does not resolve. Closed, one sentence each, and every member is reachable. */
export type CiteRefusal =
  | 'not-a-citation'
  | 'unknown-span'
  | 'empty-quote'
  | 'quote-absent'
  | 'ambiguous-quote'
  | 'offset-mismatch';

/** One sentence per refusal, which is the definition of the enum. */
export const CITE_MEANING: Readonly<Record<CiteRefusal, string>> = Object.freeze({
  'not-a-citation':
    'the value does not name a span and a quote, so there is nothing to resolve against the corpus',
  'unknown-span':
    'the cited span is not in the corpus, so the quote was never part of the evidence',
  'empty-quote': 'the quote is blank, so it points at no text and could be satisfied by any span',
  'quote-absent': 'the quote does not occur in the cited span, so the fact was not read from it',
  'ambiguous-quote':
    'the quote occurs more than once in the span, so it does not locate the text it was read from',
  'offset-mismatch': 'the given offset is not where the quote starts, so one of the two is wrong',
});

/** The enum as a list, derived from the map so the two cannot drift. */
export const CITE_REFUSALS: readonly CiteRefusal[] = Object.freeze(
  Object.keys(CITE_MEANING) as CiteRefusal[],
);

/** A citation that resolved, and how many places it could have resolved to. */
export type CiteReading =
  | {
      readonly ok: true;
      readonly span: string;
      readonly offset: number;
      readonly occurrences: number;
    }
  | { readonly ok: false; readonly refusal: CiteRefusal; readonly detail: string };

/** A fact as extracted: three references, or a reference and a value. */
export type Fact = {
  readonly subject: string;
  readonly predicate: string;
  readonly object: string;
};

/** Why a fact is held. The citation refusals are members, because they are the reasons it can fail. */
export type HeldReason = CiteRefusal | 'no-citation' | 'not-a-fact';

/** One sentence per reason. The citation sentences are the ones that refused the citation. */
export const HELD_REASON_MEANING: Readonly<Record<HeldReason, string>> = Object.freeze({
  ...CITE_MEANING,
  'no-citation':
    'the proposal carries no citation, so nothing outside the model supports the fact it states',
  'not-a-fact':
    'the proposal does not state a fact with a subject, a predicate and an object, so no key can hold it',
});

/** The held-reason enum, closed: a refusal is a member or it does not exist. */
export const HELD_REASONS: readonly HeldReason[] = Object.freeze(
  Object.keys(HELD_REASON_MEANING) as HeldReason[],
);

/** One entry of the log: what was proposed, what was decided, and the digest that fixes both. */
type EntryBody =
  | {
      readonly verdict: 'admitted';
      readonly corpus: string;
      readonly key: string;
      readonly fact: Fact;
      readonly citation: Citation;
      readonly offset: number;
    }
  | ({
      readonly verdict: 'held';
      readonly corpus: string;
      readonly citation: Citation | null;
      readonly reason: HeldReason;
      readonly detail: string;
    } & (
      | { readonly key: string; readonly fact: Fact }
      // A proposal that is not a fact has neither: the pair is one shape so "a key without a fact"
      // cannot be built, and the fold's narrowing is then a fact about the type rather than a cast.
      | { readonly key: null; readonly fact: null }
    ));

/** An entry, with the chain that makes rewriting it visible. */
export type JournalEntry = EntryBody & {
  readonly sequence: number;
  readonly previous: string;
  readonly digest: string;
};

/** The log. Append-only by construction: `recordFact` returns a new journal, never mutates one. */
export type Journal = {
  readonly entries: readonly JournalEntry[];
  readonly head: string;
};

/** The empty log. */
export const EMPTY_JOURNAL: Journal = Object.freeze({
  entries: Object.freeze([]),
  head: GENESIS,
});

/**
 * Why a log does not verify, derived from the ledger's own union rather than restated.
 *
 * A second spelling of the four names would be a second thing to keep in step with `contract.ts`, and
 * the drift would surface as a refusal a caller cannot map onto the one it already handles.
 */
export type JournalRefusal = Extract<LedgerVerdict, { readonly ok: false }>['reason'];

/** The chain verdict. */
export type JournalVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly index: number | null; readonly refusal: JournalRefusal };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return typeof value;
}

/**
 * Declare the spans a citation may point at.
 *
 * A span with no text is refused rather than admitted: every quote would fail against it, and the
 * failure would be reported as the model's, when the evidence was never there to begin with.
 */
export function declareCorpus(input: unknown): CorpusReading {
  if (!Array.isArray(input)) {
    return {
      ok: false,
      problems: Object.freeze([
        {
          path: '$',
          problem: 'not-a-list',
          detail: `$: expected a list of spans, found ${describe(input)}`,
        },
      ]),
    };
  }
  const problems: CorpusProblem[] = [];
  const spans: Span[] = [];
  const seen = new Map<string, number>();
  for (const [index, entry] of input.entries()) {
    const path = `$[${index}]`;
    if (!isRecord(entry)) {
      problems.push({
        path,
        problem: 'not-a-record',
        detail: `${path}: expected a record with an id and its text, found ${describe(entry)}`,
      });
      continue;
    }
    const rawId = entry['id'];
    if (typeof rawId !== 'string' || rawId.trim() === '') {
      problems.push({
        path: `${path}.id`,
        problem: 'empty-span-id',
        detail: `${path}.id: expected a non-empty string, found ${describe(rawId)}`,
      });
      continue;
    }
    const id = rawId.trim();
    const earlier = seen.get(id);
    if (earlier !== undefined) {
      problems.push({
        path: `${path}.id`,
        problem: 'duplicate-span',
        detail: `${path}.id: ${id} is already declared at $[${earlier}], and a citation that names two spans names neither`,
      });
      continue;
    }
    const text = entry['text'];
    if (typeof text !== 'string' || text.trim() === '') {
      problems.push({
        path: `${path}.text`,
        problem: 'empty-span-text',
        detail: `${path}.text: expected a non-empty string, found ${describe(text)}`,
      });
      continue;
    }
    seen.set(id, index);
    spans.push(Object.freeze({ id, text }));
  }
  if (problems.length > 0) return { ok: false, problems: Object.freeze(problems) };
  const ordered = [...spans].sort((left, right) => codePointCompare(left.id, right.id));
  const fingerprint = digestOf(ordered);
  return {
    ok: true,
    corpus: Object.freeze({ spans: Object.freeze(ordered), fingerprint }),
  };
}

/** The digest of anything canonical, which is the only hash this layer uses. */
function digestOf(body: unknown): string {
  return hexOf(sha256OfBytes(utf8Of(canonicalJson(body))));
}

/** Every offset a quote starts at, overlapping occurrences included. */
function offsetsOf(text: string, quote: string): readonly number[] {
  const offsets: number[] = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf(quote, from);
    if (at < 0) return offsets;
    offsets.push(at);
    // One past the start, not past the end: `aa` in `aaa` starts twice, and a citation that can
    // point at two places must say which one it means.
    from = at + 1;
  }
}

/** A citation as written, or null when the value is not one. The single shape reader. */
function readCitation(value: unknown): Citation | null {
  if (!isRecord(value)) return null;
  const span = value['span'];
  const quote = value['quote'];
  if (typeof span !== 'string' || span.trim() === '') return null;
  if (typeof quote !== 'string') return null;
  const offset = value['offset'];
  if (offset === undefined) return Object.freeze({ span: span.trim(), quote });
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) return null;
  return Object.freeze({ span: span.trim(), quote, offset });
}

/**
 * Resolve a citation against the corpus.
 *
 * A quote that appears once, with no offset, resolves to that occurrence. A quote that appears twice
 * and carries no offset does not resolve: the caller has two places it could have read the fact from,
 * and picking the first is a choice the model did not make.
 */
export function verifyCitation(corpus: Corpus, citation: unknown): CiteReading {
  const read = readCitation(citation);
  if (read === null) {
    return {
      ok: false,
      refusal: 'not-a-citation',
      detail: `$.citation: expected a span and a quote, found ${describe(citation)}. ${CITE_MEANING['not-a-citation']}`,
    };
  }
  const span = corpus.spans.find((candidate) => candidate.id === read.span);
  if (span === undefined) {
    return {
      ok: false,
      refusal: 'unknown-span',
      detail: `$.citation.span: ${JSON.stringify(read.span)} is not one of the ${corpus.spans.length} declared spans. ${CITE_MEANING['unknown-span']}`,
    };
  }
  if (read.quote.trim() === '') {
    return {
      ok: false,
      refusal: 'empty-quote',
      detail: `$.citation.quote is blank. ${CITE_MEANING['empty-quote']}`,
    };
  }
  const offsets = offsetsOf(span.text, read.quote);
  if (offsets.length === 0) {
    return {
      ok: false,
      refusal: 'quote-absent',
      detail: `$.citation.quote: ${JSON.stringify(read.quote)} does not occur in span ${span.id}. ${CITE_MEANING['quote-absent']}`,
    };
  }
  if (read.offset !== undefined) {
    if (!offsets.includes(read.offset)) {
      return {
        ok: false,
        refusal: 'offset-mismatch',
        detail: `$.citation.offset: ${read.offset} is not where ${JSON.stringify(read.quote)} starts; it starts at ${offsets.join(', ')}. ${CITE_MEANING['offset-mismatch']}`,
      };
    }
    return Object.freeze({
      ok: true as const,
      span: span.id,
      offset: read.offset,
      occurrences: offsets.length,
    });
  }
  if (offsets.length > 1) {
    return {
      ok: false,
      refusal: 'ambiguous-quote',
      detail: `$.citation: ${JSON.stringify(read.quote)} occurs ${offsets.length} times in ${span.id} at ${offsets.join(', ')}. ${CITE_MEANING['ambiguous-quote']}`,
    };
  }
  return Object.freeze({
    ok: true as const,
    span: span.id,
    offset: offsets[0] as number,
    occurrences: 1,
  });
}

/**
 * The key a fact is filed under.
 *
 * A canonical rendering of the three parts rather than a separator-joined string: any separator can
 * occur inside an identifier, so `a|b` + `c` and `a` + `b|c` would file two different facts under one
 * key, and the fold would then close a question with someone else's answer.
 */
export function factKey(fact: Fact): string {
  return canonicalJson([fact.subject, fact.predicate, fact.object]);
}

/**
 * Read a proposed fact, or every reason it is not one.
 *
 * `subject` and `predicate` are references, so surrounding whitespace is trimmed: a reference with
 * padding is the same reference, and leaving it would make a fact that never joins. `object` is left
 * exactly as written, because it may be a value -- `" 42 "` and `"42"` are different values, and the
 * one thing this module must not do is decide which one the document meant.
 */
function readFact(value: unknown): { readonly fact: Fact } | { readonly detail: string } {
  if (!isRecord(value)) {
    return {
      detail: `$.fact: expected a record with subject, predicate and object, found ${describe(value)}`,
    };
  }
  const problems: string[] = [];
  for (const field of ['subject', 'predicate', 'object'] as const) {
    const part = value[field];
    if (typeof part !== 'string' || part.trim() === '') {
      problems.push(`$.fact.${field}: expected a non-empty string, found ${describe(part)}`);
    }
  }
  if (problems.length > 0) return { detail: problems.join('; ') };
  const subject = (value['subject'] as string).trim();
  const predicate = (value['predicate'] as string).trim();
  return { fact: Object.freeze({ subject, predicate, object: value['object'] as string }) };
}

/** The corpus a journal was written against, or null for an empty one. */
function journalCorpus(journal: Journal): string | null {
  const last = journal.entries[journal.entries.length - 1];
  return last === undefined ? null : last.corpus;
}

/** Whether the chain holds. Same arithmetic as `contract.ts`, over a different entry. */
export function verifyJournal(journal: Journal): JournalVerdict {
  let previous = GENESIS;
  for (const [index, entry] of journal.entries.entries()) {
    if (entry.sequence !== index + 1) return { ok: false, index, refusal: 'sequence-gap' };
    if (entry.previous !== previous) return { ok: false, index, refusal: 'broken-chain' };
    const { digest, ...body } = entry;
    if (digestOf(body) !== digest) return { ok: false, index, refusal: 'digest-mismatch' };
    previous = digest;
  }
  if (journal.head !== previous) return { ok: false, index: null, refusal: 'head-mismatch' };
  return { ok: true };
}

/** One entry sealed onto the log. */
function seal(journal: Journal, body: EntryBody): JournalEntry {
  const headed = { sequence: journal.entries.length + 1, previous: journal.head, ...body };
  return Object.freeze({ ...headed, digest: digestOf(headed) });
}

/** What a proposal produced: a longer log, or the reason it did not extend this one. */
export type RecordOutcome =
  | { readonly ok: true; readonly journal: Journal; readonly entry: JournalEntry }
  | {
      readonly ok: false;
      readonly refusal: 'journal-broken';
      readonly verdict: JournalVerdict;
    }
  | { readonly ok: false; readonly refusal: 'corpus-moved'; readonly detail: string }
  | { readonly ok: false; readonly refusal: 'not-a-proposal'; readonly detail: string };

/**
 * Record a model's proposal, admitting it only if the corpus proves it.
 *
 * A held proposal is recorded, not dropped. The hold is the evidence that the pipeline refused
 * something and why, and a pipeline that silently drops a proposal has no way to answer the only
 * question anyone asks afterwards: what did it try to say.
 */
export function recordFact(journal: Journal, corpus: Corpus, proposal: unknown): RecordOutcome {
  const chain = verifyJournal(journal);
  if (!chain.ok) return { ok: false, refusal: 'journal-broken', verdict: chain };
  const written = journalCorpus(journal);
  if (written !== null && written !== corpus.fingerprint) {
    return {
      ok: false,
      refusal: 'corpus-moved',
      detail: `the journal was written against corpus ${written}, this call carries ${corpus.fingerprint}`,
    };
  }
  if (!isRecord(proposal)) {
    return {
      ok: false,
      refusal: 'not-a-proposal',
      detail: `$: expected a record with fact and citation, found ${describe(proposal)}`,
    };
  }
  const read = readFact(proposal['fact']);
  const rawCitation = proposal['citation'];
  const append = (body: EntryBody): RecordOutcome => {
    const entry = seal(journal, body);
    return {
      ok: true,
      journal: Object.freeze({
        entries: Object.freeze([...journal.entries, entry]),
        head: entry.digest,
      }),
      entry,
    };
  };
  if ('detail' in read) {
    return append({
      verdict: 'held',
      corpus: corpus.fingerprint,
      key: null,
      fact: null,
      citation: readCitation(rawCitation),
      reason: 'not-a-fact',
      detail: `${read.detail}. ${HELD_REASON_MEANING['not-a-fact']}`,
    });
  }
  const key = factKey(read.fact);
  // Absent and malformed are different repairs: one adds a citation, the other rewrites one. `null`
  // reads as absent, the same way `schema.ts` reads it, so two producers reach one branch.
  if (rawCitation === undefined || rawCitation === null) {
    return append({
      verdict: 'held',
      corpus: corpus.fingerprint,
      key,
      fact: read.fact,
      citation: null,
      reason: 'no-citation',
      detail: `$.citation is absent. ${HELD_REASON_MEANING['no-citation']}`,
    });
  }
  const citation = readCitation(rawCitation);
  if (citation === null) {
    return append({
      verdict: 'held',
      corpus: corpus.fingerprint,
      key,
      fact: read.fact,
      citation: null,
      reason: 'not-a-citation',
      detail: `$.citation: expected a span and a quote, found ${describe(rawCitation)}. ${CITE_MEANING['not-a-citation']}`,
    });
  }
  const resolved = verifyCitation(corpus, citation);
  if (!resolved.ok) {
    return append({
      verdict: 'held',
      corpus: corpus.fingerprint,
      key,
      fact: read.fact,
      citation,
      reason: resolved.refusal,
      detail: resolved.detail,
    });
  }
  return append({
    verdict: 'admitted',
    corpus: corpus.fingerprint,
    key,
    fact: read.fact,
    // The resolved offset is stored, not the caller's: an entry that says where its quote starts is
    // one a later audit can re-check without repeating the search that found it.
    citation: Object.freeze({
      span: resolved.span,
      quote: citation.quote,
      offset: resolved.offset,
    }),
    offset: resolved.offset,
  });
}

/** A fact that stands, and how many proposals it took. */
export type AdmittedFactState = {
  readonly verdict: 'admitted';
  readonly key: string;
  readonly fact: Fact;
  readonly citation: Citation;
  readonly offset: number;
  /** One-based position of the entry that admitted it. */
  readonly entry: number;
  /** Every entry filed under this key, including the ones that were held. */
  readonly proposals: number;
};

/** A fact that does not stand, for the reason its last proposal failed. */
export type HeldFactState = {
  readonly verdict: 'held';
  readonly key: string;
  readonly fact: Fact;
  readonly reason: HeldReason;
  readonly detail: string;
  readonly entry: number;
  readonly proposals: number;
};

/** The state a log folds into. Every field is a function of the log. */
export type JournalState = {
  /** The corpus every entry was written against. Null for an empty log. */
  readonly corpus: string | null;
  readonly admitted: readonly AdmittedFactState[];
  readonly open: readonly HeldFactState[];
  /** Entries that were not facts. They have no key, so no proposal can be their repair. */
  readonly rejected: number;
  /** Held entries whose key was admitted elsewhere: recorded, and not reopened by them. */
  readonly superseded: number;
  readonly entries: number;
};

/** Either the state, or the chain failure that stopped the fold. */
export type StateReading =
  | { readonly ok: true; readonly state: JournalState }
  | { readonly ok: false; readonly refusal: JournalRefusal; readonly index: number | null };

/**
 * Fold the log into a state.
 *
 * The two asymmetries are the design and are asserted by tests: admission is taken from the first
 * entry that admitted the key, and a hold is taken from the last entry that held it.
 */
export function stateOf(journal: Journal): StateReading {
  const chain = verifyJournal(journal);
  if (!chain.ok) return { ok: false, refusal: chain.refusal, index: chain.index };
  const counts = new Map<string, number>();
  for (const entry of journal.entries) {
    if (entry.key === null) continue;
    counts.set(entry.key, (counts.get(entry.key) ?? 0) + 1);
  }
  const admitted = new Map<string, AdmittedFactState>();
  const heldStates = new Map<string, HeldFactState>();
  let rejected = 0;
  for (const [index, entry] of journal.entries.entries()) {
    if (entry.key === null) {
      rejected += 1;
      continue;
    }
    const proposals = counts.get(entry.key) as number;
    if (entry.verdict === 'admitted') {
      if (admitted.has(entry.key)) continue;
      admitted.set(
        entry.key,
        Object.freeze({
          verdict: 'admitted' as const,
          key: entry.key,
          fact: entry.fact,
          citation: entry.citation,
          offset: entry.offset,
          entry: index + 1,
          proposals,
        }),
      );
      continue;
    }
    // Overwritten on every hold: the reason a reader has to repair is the one the last attempt hit.
    heldStates.set(
      entry.key,
      Object.freeze({
        verdict: 'held' as const,
        key: entry.key,
        fact: entry.fact,
        reason: entry.reason,
        detail: entry.detail,
        entry: index + 1,
        proposals,
      }),
    );
  }
  const byKey = (left: { key: string }, right: { key: string }): number =>
    codePointCompare(left.key, right.key);
  const open = [...heldStates.values()].filter((state) => !admitted.has(state.key)).sort(byKey);
  return {
    ok: true,
    state: Object.freeze({
      corpus: journalCorpus(journal),
      admitted: Object.freeze([...admitted.values()].sort(byKey)),
      open: Object.freeze(open),
      rejected,
      superseded: heldStates.size - open.length,
      entries: journal.entries.length,
    }),
  };
}

/** Why a session may not close. */
export type CloseRefusal = 'open-items' | 'nothing-admitted';

/** The close decision: taken from the state, and from nothing else. */
export type CloseDecision =
  | { readonly ok: true; readonly closed: number }
  | { readonly ok: false; readonly refusal: 'open-items'; readonly open: readonly Fact[] }
  | { readonly ok: false; readonly refusal: 'nothing-admitted' };

/**
 * Whether the extraction may be declared finished.
 *
 * The signature is the argument. There is no parameter for a claim, a flag or a message, so a caller
 * cannot pass the model's opinion of its own work -- the only input is a state, the state's only
 * source is the fold, and the fold's only source is `recordFact`, which derives each verdict from the
 * corpus. A pipeline that wanted to close early would have to edit a signed log to do it.
 *
 * Open items are checked before the empty case because they are the more useful refusal: a session
 * with three unresolved questions and no admitted facts is not "empty", it is unfinished.
 */
export function canClose(state: JournalState): CloseDecision {
  if (state.open.length > 0) {
    return {
      ok: false,
      refusal: 'open-items',
      open: Object.freeze(state.open.map((entry) => entry.fact)),
    };
  }
  if (state.admitted.length === 0) return { ok: false, refusal: 'nothing-admitted' };
  return { ok: true, closed: state.admitted.length };
}

/** The citation census: how many admitted facts were re-resolved, and which one was not. */
export type CitationCensus =
  | { readonly ok: true; readonly checked: number; readonly resolved: number }
  | {
      readonly ok: false;
      readonly refusal: 'journal-broken' | 'corpus-moved' | CiteRefusal;
      readonly index: number | null;
      readonly detail: string;
    };

/**
 * Re-resolve every admitted fact against the corpus it names.
 *
 * This is the instrument behind `citation resolvability = 100% for admitted facts`: it does not trust
 * the log's own record that the citation resolved, it resolves it again. A corpus that has moved
 * since is refused rather than counted, because a quote that no longer occurs may have been correct
 * when it was read, and reporting either 0% or 100% for it would be a claim neither number supports.
 */
export function verifyCitations(journal: Journal, corpus: Corpus): CitationCensus {
  const chain = verifyJournal(journal);
  if (!chain.ok) {
    return {
      ok: false,
      refusal: 'journal-broken',
      index: chain.index,
      detail: `the log does not verify (${chain.refusal}), so nothing derived from it can be audited`,
    };
  }
  let checked = 0;
  for (const [index, entry] of journal.entries.entries()) {
    if (entry.verdict !== 'admitted') continue;
    if (entry.corpus !== corpus.fingerprint) {
      return {
        ok: false,
        refusal: 'corpus-moved',
        index,
        detail: `entry ${index + 1} was admitted against corpus ${entry.corpus}, this call carries ${corpus.fingerprint}`,
      };
    }
    const resolved = verifyCitation(corpus, entry.citation);
    checked += 1;
    if (!resolved.ok) {
      return {
        ok: false,
        refusal: resolved.refusal,
        index,
        detail: `entry ${index + 1}: ${resolved.detail}`,
      };
    }
  }
  return { ok: true, checked, resolved: checked };
}

/** A parameter of a tool the model may call. */
export type ToolParameter = {
  readonly name: string;
  readonly type?: string;
  readonly required?: boolean;
};

/** A tool schema, as an MCP-style server would declare it. */
export type ToolSchema = {
  readonly name: string;
  readonly parameters: readonly ToolParameter[];
};

/** Why a tool may not be exposed. */
export type ToolRefusal =
  'not-a-tool' | 'self-reported-completion' | 'unnamed-parameter' | 'duplicate-parameter';

/** One sentence per refusal, which is the definition of the enum. */
export const TOOL_REFUSAL_MEANING: Readonly<Record<ToolRefusal, string>> = Object.freeze({
  'not-a-tool':
    'the value does not declare a name and a parameter list, so there is nothing to admit or refuse',
  'self-reported-completion':
    'the tool lets the model declare the work finished, and completion must come from an evaluation of the work',
  'unnamed-parameter':
    'a parameter has no name, so nothing about it can be checked, including whether it is a completion claim',
  'duplicate-parameter':
    'two parameters share a name, so one of them is silently unreachable when the tool is called',
});

/**
 * Parameter names whose meaning is "the work is over".
 *
 * Exact matches, plus three suffixes. The suffix rule is not pedantry: `task_done` and `isCompleted`
 * are the same claim spelled longer, and a check that only caught the bare forms would be a rule
 * every tool author satisfies by accident of naming. `status` is exact-only on purpose -- `http_status`
 * is a value the tool returns about something else, and refusing it would teach authors that the
 * check is noise.
 */
const COMPLETION_NAMES: readonly string[] = Object.freeze([
  'done',
  'completed',
  'complete',
  'finished',
  'status',
]);

const COMPLETION_SUFFIXES: readonly string[] = Object.freeze(['done', 'completed', 'finished']);

/** A parameter name reduced to letters and digits, so `mark_done` and `markDone` compare equal. */
function normaliseName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/gu, '');
}

function claimsCompletion(name: string): boolean {
  const normalised = normaliseName(name);
  return (
    COMPLETION_NAMES.includes(normalised) ||
    COMPLETION_SUFFIXES.some((suffix) => normalised.endsWith(suffix))
  );
}

/** Either the tool, or the reason it may not be exposed. */
export type ToolAdmission =
  | { readonly ok: true; readonly tool: ToolSchema }
  | { readonly ok: false; readonly refusal: ToolRefusal; readonly detail: string };

/**
 * Refuse a tool that lets the model declare its own completion.
 *
 * The check is on *parameters*, not on the tool's name: a tool called `mark_done` is a human action
 * the model may request, and a parameter called `done` is the model grading its own work. Only the
 * second makes `canClose` a suggestion.
 */
export function admitTool(candidate: unknown): ToolAdmission {
  if (!isRecord(candidate)) {
    return {
      ok: false,
      refusal: 'not-a-tool',
      detail: `$: expected a record with a name and parameters, found ${describe(candidate)}. ${TOOL_REFUSAL_MEANING['not-a-tool']}`,
    };
  }
  const name = candidate['name'];
  if (typeof name !== 'string' || name.trim() === '') {
    return {
      ok: false,
      refusal: 'not-a-tool',
      detail: `$.name: expected a non-empty string, found ${describe(name)}. ${TOOL_REFUSAL_MEANING['not-a-tool']}`,
    };
  }
  const parameters = candidate['parameters'];
  if (!Array.isArray(parameters)) {
    return {
      ok: false,
      refusal: 'not-a-tool',
      detail: `$.parameters: expected a list, found ${describe(parameters)}. ${TOOL_REFUSAL_MEANING['not-a-tool']}`,
    };
  }
  const seen = new Set<string>();
  const admitted: ToolParameter[] = [];
  for (const [index, parameter] of parameters.entries()) {
    const path = `$.parameters[${index}]`;
    if (!isRecord(parameter)) {
      return {
        ok: false,
        refusal: 'unnamed-parameter',
        detail: `${path}: expected a record with a name, found ${describe(parameter)}. ${TOOL_REFUSAL_MEANING['unnamed-parameter']}`,
      };
    }
    const parameterName = parameter['name'];
    if (typeof parameterName !== 'string' || parameterName.trim() === '') {
      return {
        ok: false,
        refusal: 'unnamed-parameter',
        detail: `${path}.name: expected a non-empty string, found ${describe(parameterName)}. ${TOOL_REFUSAL_MEANING['unnamed-parameter']}`,
      };
    }
    if (claimsCompletion(parameterName)) {
      return {
        ok: false,
        refusal: 'self-reported-completion',
        detail: `${path}.name: ${JSON.stringify(parameterName)} lets the model declare the work finished. ${TOOL_REFUSAL_MEANING['self-reported-completion']}`,
      };
    }
    const key = normaliseName(parameterName);
    if (seen.has(key)) {
      return {
        ok: false,
        refusal: 'duplicate-parameter',
        detail: `${path}.name: ${JSON.stringify(parameterName)} repeats an earlier parameter once case and punctuation are set aside. ${TOOL_REFUSAL_MEANING['duplicate-parameter']}`,
      };
    }
    seen.add(key);
    admitted.push(
      Object.freeze({
        name: parameterName,
        ...(typeof parameter['type'] === 'string' ? { type: parameter['type'] } : {}),
        ...(typeof parameter['required'] === 'boolean' ? { required: parameter['required'] } : {}),
      }),
    );
  }
  return {
    ok: true,
    tool: Object.freeze({ name: name.trim(), parameters: Object.freeze(admitted) }),
  };
}
