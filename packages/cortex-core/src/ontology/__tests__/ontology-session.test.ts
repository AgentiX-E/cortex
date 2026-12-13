/**
 * The extraction session: evidence decides, the log is the state, and no model closes its own work.
 *
 * The properties this file exists to hold: a citation resolves or the fact is held; the state is a
 * function of the log alone; admission cannot be undone by a later bad proposal; `canClose` has no
 * parameter for a claim; and the held-reason enum has no member that no input can reach.
 */

import { describe, expect, it } from 'vitest';

import { GENESIS } from '../contract.js';
import {
  CITE_MEANING,
  CITE_REFUSALS,
  EMPTY_JOURNAL,
  HELD_REASON_MEANING,
  HELD_REASONS,
  TOOL_REFUSAL_MEANING,
  admitTool,
  canClose,
  declareCorpus,
  factKey,
  recordFact,
  stateOf,
  verifyCitation,
  verifyCitations,
  verifyJournal,
  type Corpus,
  type Fact,
  type Journal,
  type JournalEntry,
  type JournalState,
} from '../session.js';

const SPANS = [
  { id: 'abstract', text: 'Aspirin inhibits COX-1 in platelets. Aspirin also inhibits COX-2.' },
  { id: 'methods', text: 'We measured platelet aggregation after 10 mg of aspirin.' },
];

const ASPIRIN: Fact = { subject: 'DB:aspirin', predicate: 'RO:inhibits', object: 'GO:0005737' };
const COX2: Fact = { subject: 'DB:aspirin', predicate: 'RO:inhibits', object: 'GO:0005741' };

function corpusOf(spans: unknown = SPANS): Corpus {
  const reading = declareCorpus(spans);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.corpus;
}

function record(
  journal: Journal,
  corpus: Corpus,
  proposal: unknown,
): { journal: Journal; entry: JournalEntry } {
  const outcome = recordFact(journal, corpus, proposal);
  if (!outcome.ok) throw new Error(`${outcome.refusal}`);
  return { journal: outcome.journal, entry: outcome.entry };
}

function stateOfOrThrow(journal: Journal): JournalState {
  const reading = stateOf(journal);
  if (!reading.ok) throw new Error(reading.refusal);
  return reading.state;
}

const cited = { fact: ASPIRIN, citation: { span: 'abstract', quote: 'Aspirin inhibits COX-1' } };

describe('declaring the corpus', () => {
  it('refuses a value that is not a list', () => {
    const reading = declareCorpus({ id: 'a', text: 'b' });
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.problems[0]?.problem).toBe('not-a-list');
  });

  it('says what a refused entry was, including null and a list', () => {
    for (const [value, expected] of [
      [null, 'null'],
      [[], 'a list'],
    ] as const) {
      const reading = declareCorpus([value]);
      expect(reading.ok).toBe(false);
      if (!reading.ok) expect(reading.problems[0]?.detail).toContain(expected);
    }
  });

  it('refuses an entry that is not a record', () => {
    const reading = declareCorpus(['abstract']);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.problems[0]?.problem).toBe('not-a-record');
    expect(reading.problems[0]?.path).toBe('$[0]');
  });

  it('refuses an empty identifier and a repeated one', () => {
    const empty = declareCorpus([{ id: ' ', text: 'x' }]);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.problems[0]?.problem).toBe('empty-span-id');

    const repeated = declareCorpus([
      { id: 'a', text: 'x' },
      { id: 'a', text: 'y' },
    ]);
    expect(repeated.ok).toBe(false);
    if (!repeated.ok) {
      expect(repeated.problems[0]?.problem).toBe('duplicate-span');
      expect(repeated.problems[0]?.detail).toContain('$[0]');
    }
  });

  it('refuses a span with no text, because no quote could resolve in it', () => {
    const reading = declareCorpus([{ id: 'a', text: '   ' }]);
    expect(reading.ok).toBe(false);
    if (!reading.ok) {
      expect(reading.problems[0]?.problem).toBe('empty-span-text');
      expect(reading.problems[0]?.path).toBe('$[0].text');
    }
  });

  it('orders the spans by identifier and fingerprints them without depending on that order', () => {
    const forward = corpusOf(SPANS);
    const backward = corpusOf([...SPANS].reverse());
    expect(forward.spans.map((span) => span.id)).toEqual(['abstract', 'methods']);
    expect(backward.fingerprint).toBe(forward.fingerprint);
  });

  it('fingerprints one changed character as a different corpus', () => {
    const abstract = SPANS[0] as { id: string; text: string };
    const changed = corpusOf([{ id: 'abstract', text: `${abstract.text} ` }, SPANS[1]]);
    expect(changed.fingerprint).not.toBe(corpusOf().fingerprint);
  });
});

describe('resolving a citation', () => {
  it('resolves a quote that occurs once, and reports where', () => {
    const reading = verifyCitation(corpusOf(), {
      span: 'abstract',
      quote: 'inhibits COX-1',
    });
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.offset).toBe(8);
    expect(reading.occurrences).toBe(1);
  });

  it('resolves the occurrence the offset names when the quote occurs twice', () => {
    const reading = verifyCitation(corpusOf(), {
      span: 'abstract',
      quote: 'Aspirin',
      offset: 37,
    });
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.offset).toBe(37);
    expect(reading.occurrences).toBe(2);
  });

  it('refuses a quote that occurs twice and carries no offset', () => {
    const reading = verifyCitation(corpusOf(), { span: 'abstract', quote: 'Aspirin' });
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.refusal).toBe('ambiguous-quote');
    expect(reading.detail).toContain('0, 37');
    expect(reading.detail.endsWith(CITE_MEANING['ambiguous-quote'])).toBe(true);
  });

  it('counts overlapping occurrences, because both are places the quote starts', () => {
    const corpus = corpusOf([{ id: 'runs', text: 'aaa' }]);
    const bare = verifyCitation(corpus, { span: 'runs', quote: 'aa' });
    expect(bare.ok).toBe(false);
    if (!bare.ok) expect(bare.refusal).toBe('ambiguous-quote');

    const pinned = verifyCitation(corpus, { span: 'runs', quote: 'aa', offset: 1 });
    expect(pinned.ok).toBe(true);
    if (pinned.ok) expect(pinned.occurrences).toBe(2);
  });

  it('refuses a span the corpus does not hold', () => {
    const reading = verifyCitation(corpusOf(), { span: 'results', quote: 'aspirin' });
    expect(reading.ok).toBe(false);
    if (!reading.ok) {
      expect(reading.refusal).toBe('unknown-span');
      expect(reading.detail).toContain('results');
    }
  });

  it('refuses a blank quote, which any span could satisfy', () => {
    const reading = verifyCitation(corpusOf(), { span: 'abstract', quote: '   ' });
    expect(reading.ok).toBe(false);
    if (!reading.ok) expect(reading.refusal).toBe('empty-quote');
  });

  it('refuses a quote the span does not contain', () => {
    const reading = verifyCitation(corpusOf(), { span: 'methods', quote: 'inhibits COX-1' });
    expect(reading.ok).toBe(false);
    if (!reading.ok) {
      expect(reading.refusal).toBe('quote-absent');
      expect(reading.detail).toContain('methods');
    }
  });

  it('refuses an offset that is not where the quote starts', () => {
    const reading = verifyCitation(corpusOf(), {
      span: 'abstract',
      quote: 'inhibits COX-1',
      offset: 9,
    });
    expect(reading.ok).toBe(false);
    if (!reading.ok) {
      expect(reading.refusal).toBe('offset-mismatch');
      expect(reading.detail).toContain('8');
    }
  });

  it('refuses five shapes that are not citations at all', () => {
    for (const value of [
      null,
      'abstract',
      { span: 'abstract' },
      { span: 'abstract', quote: 'x', offset: -1 },
      { span: 'abstract', quote: 'x', offset: 1.5 },
      { span: '  ', quote: 'x' },
    ]) {
      const reading = verifyCitation(corpusOf(), value);
      expect(reading.ok).toBe(false);
      if (!reading.ok) expect(reading.refusal).toBe('not-a-citation');
    }
  });

  it('reaches every refusal the enum declares', () => {
    const corpus = corpusOf([...SPANS, { id: 'runs', text: 'aaa' }]);
    const refusals = new Set<string>();
    for (const value of [
      null,
      { span: 'nowhere', quote: 'x' },
      { span: 'abstract', quote: ' ' },
      { span: 'abstract', quote: 'not in there' },
      { span: 'abstract', quote: 'Aspirin' },
      { span: 'abstract', quote: 'Aspirin', offset: 1 },
    ]) {
      const reading = verifyCitation(corpus, value);
      if (!reading.ok) refusals.add(reading.refusal);
    }
    expect([...refusals].sort()).toEqual([...CITE_REFUSALS].sort());
  });
});

describe('recording a proposal', () => {
  it('admits a cited fact and seals it onto the chain', () => {
    const corpus = corpusOf();
    const { journal, entry } = record(EMPTY_JOURNAL, corpus, cited);
    expect(entry.verdict).toBe('admitted');
    if (entry.verdict !== 'admitted') return;
    expect(entry.sequence).toBe(1);
    expect(entry.previous).toBe(GENESIS);
    expect(entry.corpus).toBe(corpus.fingerprint);
    expect(entry.offset).toBe(0);
    expect(entry.citation).toEqual({
      span: 'abstract',
      quote: 'Aspirin inhibits COX-1',
      offset: 0,
    });
    expect(journal.head).toBe(entry.digest);
    expect(verifyJournal(journal).ok).toBe(true);
  });

  it('holds a fact with no citation, and records the hold', () => {
    const { journal, entry } = record(EMPTY_JOURNAL, corpusOf(), { fact: ASPIRIN });
    expect(entry.verdict).toBe('held');
    if (entry.verdict !== 'held') return;
    expect(entry.reason).toBe('no-citation');
    expect(entry.key).toBe(factKey(ASPIRIN));
    expect(entry.detail.endsWith(HELD_REASON_MEANING['no-citation'])).toBe(true);
    expect(journal.entries).toHaveLength(1);
  });

  it('reads a null citation as an absent one', () => {
    const { entry } = record(EMPTY_JOURNAL, corpusOf(), { fact: ASPIRIN, citation: null });
    expect(entry.verdict).toBe('held');
    if (entry.verdict === 'held') expect(entry.reason).toBe('no-citation');
  });

  it('holds a proposal that is not a fact, and names every field that is not one', () => {
    const { entry } = record(EMPTY_JOURNAL, corpusOf(), {
      fact: { subject: '', predicate: 7 },
      citation: { span: 'abstract', quote: 'Aspirin' },
    });
    expect(entry.verdict).toBe('held');
    if (entry.verdict !== 'held') return;
    expect(entry.reason).toBe('not-a-fact');
    expect(entry.key).toBeNull();
    expect(entry.fact).toBeNull();
    expect(entry.detail).toContain('$.fact.subject');
    expect(entry.detail).toContain('$.fact.predicate');
    expect(entry.detail).toContain('$.fact.object');
  });

  it('holds a fact that is not a record at all', () => {
    const { entry } = record(EMPTY_JOURNAL, corpusOf(), {
      fact: 'aspirin inhibits COX-1',
      citation: { span: 'abstract', quote: 'Aspirin' },
    });
    expect(entry.verdict).toBe('held');
    if (entry.verdict !== 'held') return;
    expect(entry.reason).toBe('not-a-fact');
    expect(entry.detail).toContain('$.fact');
  });

  it('holds a citation that is not one, and keeps the fact it was attached to', () => {
    const { entry } = record(EMPTY_JOURNAL, corpusOf(), { fact: ASPIRIN, citation: 'abstract' });
    expect(entry.verdict).toBe('held');
    if (entry.verdict !== 'held') return;
    expect(entry.reason).toBe('not-a-citation');
    expect(entry.key).toBe(factKey(ASPIRIN));
    expect(entry.citation).toBeNull();
  });

  it('holds a fact citing a span that does not exist, and one citing text that is not there', () => {
    const missingSpan = record(EMPTY_JOURNAL, corpusOf(), {
      fact: ASPIRIN,
      citation: { span: 'results', quote: 'Aspirin' },
    });
    expect(missingSpan.entry.verdict).toBe('held');
    if (missingSpan.entry.verdict === 'held') {
      expect(missingSpan.entry.reason).toBe('unknown-span');
    }

    const missingQuote = record(EMPTY_JOURNAL, corpusOf(), {
      fact: ASPIRIN,
      citation: { span: 'methods', quote: 'inhibits COX-1' },
    });
    expect(missingQuote.entry.verdict).toBe('held');
    if (missingQuote.entry.verdict === 'held') {
      expect(missingQuote.entry.reason).toBe('quote-absent');
    }
  });

  it('refuses to extend a journal with a second corpus', () => {
    const first = corpusOf();
    const second = corpusOf([{ id: 'abstract', text: 'Something else entirely.' }]);
    const { journal } = record(EMPTY_JOURNAL, first, cited);
    const outcome = recordFact(journal, second, cited);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal).toBe('corpus-moved');
    if (outcome.refusal === 'corpus-moved') {
      expect(outcome.detail).toContain(first.fingerprint);
      expect(outcome.detail).toContain(second.fingerprint);
    }
  });

  it('refuses a proposal that is not a record, because there is nothing to log', () => {
    const outcome = recordFact(EMPTY_JOURNAL, corpusOf(), 'extract this');
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal).toBe('not-a-proposal');
  });

  it('refuses to extend a log whose chain does not verify', () => {
    const corpus = corpusOf();
    const { journal } = record(EMPTY_JOURNAL, corpus, cited);
    const forged: Journal = { entries: journal.entries, head: 'f'.repeat(64) };
    const outcome = recordFact(forged, corpus, cited);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal).toBe('journal-broken');
    if (outcome.refusal === 'journal-broken') {
      expect(outcome.verdict.ok).toBe(false);
      if (!outcome.verdict.ok) expect(outcome.verdict.refusal).toBe('head-mismatch');
    }
  });

  it('trims the references and leaves the value exactly as written', () => {
    const corpus = corpusOf();
    const { entry } = record(EMPTY_JOURNAL, corpus, {
      fact: { subject: '  DB:aspirin ', predicate: ' RO:inhibits', object: ' 42 ' },
      citation: { span: 'methods', quote: 'platelet aggregation' },
    });
    expect(entry.verdict).toBe('admitted');
    if (entry.verdict !== 'admitted') return;
    expect(entry.fact.subject).toBe('DB:aspirin');
    expect(entry.fact.predicate).toBe('RO:inhibits');
    // A value with padding is the value the document carried: `" 42 "` and `"42"` differ.
    expect(entry.fact.object).toBe(' 42 ');
  });

  it('files one fact under one key, whatever order its parts were written in', () => {
    const corpus = corpusOf();
    const { journal } = record(EMPTY_JOURNAL, corpus, cited);
    const again = record(journal, corpus, {
      fact: { object: ASPIRIN.object, predicate: ASPIRIN.predicate, subject: ASPIRIN.subject },
      citation: { span: 'abstract', quote: 'Aspirin', offset: 37 },
    });
    const state = stateOfOrThrow(again.journal);
    expect(state.admitted).toHaveLength(1);
    expect(state.admitted[0]?.proposals).toBe(2);
  });
});

describe('verifying the chain', () => {
  const corpus = corpusOf();
  const first = record(EMPTY_JOURNAL, corpus, cited);
  const second = record(first.journal, corpus, {
    fact: COX2,
    citation: { span: 'methods', quote: '10 mg' },
  });

  it('accepts the empty log and a log it built itself', () => {
    expect(verifyJournal(EMPTY_JOURNAL).ok).toBe(true);
    expect(verifyJournal(second.journal).ok).toBe(true);
  });

  it('refuses a rewritten sequence number', () => {
    const entry = second.journal.entries[0] as JournalEntry;
    const journal: Journal = {
      entries: [{ ...entry, sequence: 5 }, second.journal.entries[1] as JournalEntry],
      head: second.journal.head,
    };
    const verdict = verifyJournal(journal);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.refusal).toBe('sequence-gap');
      expect(verdict.index).toBe(0);
    }
  });

  it('refuses a record whose previous link was changed', () => {
    const entry = second.journal.entries[1] as JournalEntry;
    const journal: Journal = {
      entries: [second.journal.entries[0] as JournalEntry, { ...entry, previous: 'a'.repeat(64) }],
      head: second.journal.head,
    };
    const verdict = verifyJournal(journal);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.refusal).toBe('broken-chain');
  });

  it('refuses a record whose content was changed under its digest', () => {
    const entry = second.journal.entries[0] as JournalEntry;
    if (entry.verdict !== 'admitted') throw new Error('expected an admitted entry');
    const journal: Journal = {
      entries: [
        { ...entry, fact: { ...entry.fact, object: 'GO:9999999' } },
        second.journal.entries[1] as JournalEntry,
      ],
      head: second.journal.head,
    };
    const verdict = verifyJournal(journal);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.refusal).toBe('digest-mismatch');
      expect(verdict.index).toBe(0);
    }
  });

  it('refuses a head that does not name the last digest', () => {
    const journal: Journal = { entries: second.journal.entries, head: GENESIS };
    const verdict = verifyJournal(journal);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.refusal).toBe('head-mismatch');
      expect(verdict.index).toBeNull();
    }
  });
});

describe('deriving the state', () => {
  it('folds an empty log into an empty state', () => {
    const state = stateOfOrThrow(EMPTY_JOURNAL);
    expect(state).toEqual({
      corpus: null,
      admitted: [],
      open: [],
      rejected: 0,
      superseded: 0,
      entries: 0,
    });
  });

  it('orders admitted facts by key, so two runs over one log agree', () => {
    const corpus = corpusOf();
    let journal = record(EMPTY_JOURNAL, corpus, {
      fact: COX2,
      citation: { span: 'abstract', quote: 'COX-2' },
    }).journal;
    journal = record(journal, corpus, cited).journal;
    const state = stateOfOrThrow(journal);
    expect(state.admitted.map((entry) => entry.key)).toEqual(
      [factKey(ASPIRIN), factKey(COX2)].sort((left, right) => (left < right ? -1 : 1)),
    );
    expect(state.corpus).toBe(corpus.fingerprint);
  });

  it('keeps the first admission when the same fact is proposed again', () => {
    const corpus = corpusOf();
    const first = record(EMPTY_JOURNAL, corpus, cited);
    const again = record(first.journal, corpus, {
      fact: ASPIRIN,
      citation: { span: 'abstract', quote: 'Aspirin', offset: 37 },
    });
    const state = stateOfOrThrow(again.journal);
    expect(state.admitted).toHaveLength(1);
    expect(state.admitted[0]?.entry).toBe(1);
    expect(state.superseded).toBe(0);
  });

  it('does not let a bad re-proposal reopen a fact that stands', () => {
    // The denial-of-closure this forbids: admit, then propose the same fact without a citation, and
    // the session must not become unclosable because the model kept talking.
    const corpus = corpusOf();
    const good = record(EMPTY_JOURNAL, corpus, cited);
    const bad = record(good.journal, corpus, { fact: ASPIRIN });
    const state = stateOfOrThrow(bad.journal);
    expect(state.open).toHaveLength(0);
    expect(state.admitted).toHaveLength(1);
    expect(state.superseded).toBe(1);
    expect(canClose(state).ok).toBe(true);
  });

  it('closes a question that a later proposal answers', () => {
    const corpus = corpusOf();
    const held = record(EMPTY_JOURNAL, corpus, { fact: ASPIRIN });
    const fixed = record(held.journal, corpus, cited);
    const state = stateOfOrThrow(fixed.journal);
    expect(state.open).toHaveLength(0);
    expect(state.admitted).toHaveLength(1);
    expect(state.superseded).toBe(1);
    expect(state.admitted[0]?.proposals).toBe(2);
  });

  it('keeps the reason the last attempt failed, because that is the one to repair', () => {
    const corpus = corpusOf();
    const first = record(EMPTY_JOURNAL, corpus, { fact: ASPIRIN });
    const second = record(first.journal, corpus, {
      fact: ASPIRIN,
      citation: { span: 'results', quote: 'Aspirin' },
    });
    const state = stateOfOrThrow(second.journal);
    expect(state.open).toHaveLength(1);
    expect(state.open[0]?.reason).toBe('unknown-span');
    expect(state.open[0]?.entry).toBe(2);
    expect(state.open[0]?.proposals).toBe(2);
  });

  it('counts a proposal that is not a fact as rejected rather than open', () => {
    const corpus = corpusOf();
    const { journal } = record(EMPTY_JOURNAL, corpus, {
      fact: { subject: 'DB:aspirin' },
      citation: { span: 'abstract', quote: 'Aspirin' },
    });
    const state = stateOfOrThrow(journal);
    expect(state.rejected).toBe(1);
    expect(state.open).toHaveLength(0);
    expect(state.admitted).toHaveLength(0);
  });

  it('refuses to fold a log that does not verify, and names the entry', () => {
    const corpus = corpusOf();
    const { journal } = record(EMPTY_JOURNAL, corpus, cited);
    const reading = stateOf({ entries: journal.entries, head: 'b'.repeat(64) });
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.refusal).toBe('head-mismatch');
    expect(reading.index).toBeNull();
  });

  it('replays every prefix of the log into the state that log reached', () => {
    const corpus = corpusOf();
    const proposals: readonly unknown[] = [
      cited,
      { fact: COX2 },
      { fact: COX2, citation: { span: 'methods', quote: '10 mg' } },
      { fact: { subject: 'x' } },
      { fact: ASPIRIN, citation: { span: 'abstract', quote: 'Aspirin' } },
    ];
    let journal = EMPTY_JOURNAL;
    const reached: JournalState[] = [stateOfOrThrow(journal)];
    for (const proposal of proposals) {
      journal = record(journal, corpus, proposal).journal;
      reached.push(stateOfOrThrow(journal));
    }
    for (const [index, expected] of reached.entries()) {
      const entries = journal.entries.slice(0, index);
      const head = entries[entries.length - 1]?.digest ?? GENESIS;
      const replayed = stateOfOrThrow({ entries, head });
      expect(replayed).toEqual(expected);
      expect(replayed.entries).toBe(index);
    }
  });
});

describe('closing the session', () => {
  const corpus = corpusOf();

  it('closes when every fact stands', () => {
    const { journal } = record(EMPTY_JOURNAL, corpus, cited);
    const decision = canClose(stateOfOrThrow(journal));
    expect(decision).toEqual({ ok: true, closed: 1 });
  });

  it('refuses while an item is open, and hands back the facts that are open', () => {
    const first = record(EMPTY_JOURNAL, corpus, cited);
    const second = record(first.journal, corpus, { fact: COX2 });
    const decision = canClose(stateOfOrThrow(second.journal));
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.refusal).toBe('open-items');
    if (decision.refusal === 'open-items') expect(decision.open).toEqual([COX2]);
  });

  it('refuses a session that admitted nothing', () => {
    const decision = canClose(stateOfOrThrow(EMPTY_JOURNAL));
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.refusal).toBe('nothing-admitted');
  });

  it('reports the open items rather than the emptiness when both are true', () => {
    // Both refusals are correct and one is more useful: "you have three unanswered questions" tells
    // the caller what to do, and "nothing was admitted" would be read as "start over".
    const { journal } = record(EMPTY_JOURNAL, corpus, { fact: ASPIRIN });
    const decision = canClose(stateOfOrThrow(journal));
    expect(decision.ok).toBe(false);
    if (!decision.ok) expect(decision.refusal).toBe('open-items');
  });

  it('takes nothing but the state, so there is no argument a completion claim could travel in', () => {
    // `canClose.length` is a fact about the signature, not a style preference: a second parameter
    // would be the slot a caller passes `true` into.
    expect(canClose.length).toBe(1);
  });
});

describe('auditing the citations', () => {
  const corpus = corpusOf();

  it('re-resolves every admitted fact, and counts what it checked', () => {
    const first = record(EMPTY_JOURNAL, corpus, cited);
    const second = record(first.journal, corpus, {
      fact: COX2,
      citation: { span: 'abstract', quote: 'COX-2' },
    });
    expect(verifyCitations(second.journal, corpus)).toEqual({ ok: true, checked: 2, resolved: 2 });
  });

  it('counts only the facts that stand, so a hold cannot inflate resolvability', () => {
    const corpus = corpusOf();
    const admitted = record(EMPTY_JOURNAL, corpus, cited);
    const held = record(admitted.journal, corpus, { fact: COX2 });
    const census = verifyCitations(held.journal, corpus);
    expect(census).toEqual({ ok: true, checked: 1, resolved: 1 });
  });

  it('reports a zero-check audit as zero rather than as a pass with no work', () => {
    const empty = verifyCitations(EMPTY_JOURNAL, corpus);
    expect(empty).toEqual({ ok: true, checked: 0, resolved: 0 });
  });

  it('refuses to audit against a corpus the facts were not admitted against', () => {
    const other = corpusOf([{ id: 'abstract', text: 'Different text about aspirin.' }]);
    const { journal } = record(EMPTY_JOURNAL, corpus, cited);
    const census = verifyCitations(journal, other);
    expect(census.ok).toBe(false);
    if (census.ok) return;
    expect(census.refusal).toBe('corpus-moved');
    expect(census.index).toBe(0);
  });

  it('catches a corpus whose text does not match the digest it claims', () => {
    // The audit does not trust the fingerprint: it resolves the quote again. A corpus rebuilt with
    // the same identifier and different text therefore fails as a citation, not as a pass.
    const { journal } = record(EMPTY_JOURNAL, corpus, cited);
    const forged: Corpus = {
      spans: [{ id: 'abstract', text: 'Nothing of the sort was written here.' }],
      fingerprint: corpus.fingerprint,
    };
    const census = verifyCitations(journal, forged);
    expect(census.ok).toBe(false);
    if (census.ok) return;
    expect(census.refusal).toBe('quote-absent');
  });

  it('refuses to audit a log that does not verify', () => {
    const { journal } = record(EMPTY_JOURNAL, corpus, cited);
    const census = verifyCitations({ entries: journal.entries, head: GENESIS }, corpus);
    expect(census.ok).toBe(false);
    if (census.ok) return;
    expect(census.refusal).toBe('journal-broken');
  });
});

describe('admitting a tool', () => {
  it('admits a tool whose parameters are inputs', () => {
    const reading = admitTool({
      name: ' lookup ',
      parameters: [
        { name: 'query', type: 'string', required: true },
        { name: 'limit', type: 'integer' },
      ],
    });
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.tool.name).toBe('lookup');
    expect(reading.tool.parameters).toEqual([
      { name: 'query', type: 'string', required: true },
      { name: 'limit', type: 'integer' },
    ]);
  });

  it('refuses a tool that lets the model declare its own completion', () => {
    for (const name of [
      'done',
      'DONE',
      'completed',
      'complete',
      'finished',
      'task_done',
      'isCompleted',
    ]) {
      const reading = admitTool({ name: 'extract', parameters: [{ name }] });
      expect(reading.ok).toBe(false);
      if (reading.ok) continue;
      expect(reading.refusal).toBe('self-reported-completion');
      expect(reading.detail).toContain(name);
      expect(reading.detail.endsWith(TOOL_REFUSAL_MEANING['self-reported-completion'])).toBe(true);
    }
  });

  it('refuses a bare status parameter and admits one that reports on something else', () => {
    expect(admitTool({ name: 'extract', parameters: [{ name: 'status' }] }).ok).toBe(false);
    // A boundary, stated rather than accidental: `status` is a completion claim, `http_status` is a
    // value about a request, and a check that refused both would be turned off by its users.
    expect(admitTool({ name: 'fetch', parameters: [{ name: 'http_status' }] }).ok).toBe(true);
    expect(admitTool({ name: 'fetch', parameters: [{ name: 'order_status' }] }).ok).toBe(true);
  });

  it('refuses three shapes that are not a tool', () => {
    for (const value of [null, 'extract', { name: 'extract' }, { name: '', parameters: [] }]) {
      const reading = admitTool(value);
      expect(reading.ok).toBe(false);
      if (!reading.ok) expect(reading.refusal).toBe('not-a-tool');
    }
  });

  it('refuses a parameter with no name, and two parameters that are one name', () => {
    for (const parameters of [[null], [{ name: '  ' }]]) {
      const reading = admitTool({ name: 'extract', parameters });
      expect(reading.ok).toBe(false);
      if (!reading.ok) expect(reading.refusal).toBe('unnamed-parameter');
    }
    const repeated = admitTool({
      name: 'extract',
      parameters: [{ name: 'query' }, { name: 'Query' }, { name: 'que_ry' }],
    });
    expect(repeated.ok).toBe(false);
    if (!repeated.ok) expect(repeated.refusal).toBe('duplicate-parameter');
  });

  it('names one field the author can change, for every refusal it makes', () => {
    for (const value of [null, { name: 'extract', parameters: [{}] }]) {
      const reading = admitTool(value);
      expect(reading.ok).toBe(false);
      if (!reading.ok) expect(reading.detail).toMatch(/\$[.:[]/u);
    }
  });
});

describe('the held-reason enum', () => {
  it('declares every member of a closed set, with one sentence each', () => {
    expect(Object.keys(HELD_REASON_MEANING)).toEqual([...HELD_REASONS]);
    for (const reason of HELD_REASONS)
      expect(HELD_REASON_MEANING[reason].length).toBeGreaterThan(20);
  });

  it('leaves no member unreachable from a real proposal', () => {
    const corpus = corpusOf();
    const proposals: readonly unknown[] = [
      { fact: ASPIRIN },
      { fact: { subject: 'x' }, citation: { span: 'abstract', quote: 'Aspirin' } },
      { fact: ASPIRIN, citation: null },
      { fact: ASPIRIN, citation: 'abstract' },
      { fact: ASPIRIN, citation: { span: 'results', quote: 'Aspirin' } },
      { fact: ASPIRIN, citation: { span: 'abstract', quote: ' ' } },
      { fact: ASPIRIN, citation: { span: 'abstract', quote: 'nothing like this' } },
      { fact: ASPIRIN, citation: { span: 'abstract', quote: 'Aspirin' } },
      { fact: ASPIRIN, citation: { span: 'abstract', quote: 'Aspirin', offset: 1 } },
    ];
    const reached = new Set<string>();
    let journal = EMPTY_JOURNAL;
    for (const proposal of proposals) {
      const outcome = record(journal, corpus, proposal);
      journal = outcome.journal;
      if (outcome.entry.verdict === 'held') reached.add(outcome.entry.reason);
    }
    expect([...reached].sort()).toEqual([...HELD_REASONS].sort());
  });
});
