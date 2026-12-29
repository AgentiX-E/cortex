/**
 * The pure proposal module: the citation-checked reply, the content-derived id, the decision
 * transition and its replay and conflict rules, the memory card an approval stands for, the book
 * round-trip and the closed component summary.
 */
import { describe, expect, it } from 'vitest';

import {
  PROPOSAL_BOOK_VERSION,
  decideProposal,
  decideProposalBook,
  emptyProposalBook,
  parseProposalBook,
  proposalCard,
  proposalComponent,
  proposalDigest,
  proposalId,
  proposalOf,
  putProposal,
  serialiseProposalBook,
} from '../proposal.js';
import type { Proposal, ProposalBook } from '../proposal.js';

const OFFERED = ['passage-1', 'passage-2', 'passage-3'];

function admitted(): Proposal {
  const outcome = proposalOf(
    'how many books does alice own',
    { answer: 'three books', citations: ['passage-1'] },
    OFFERED,
  );
  if (!outcome.ok) throw new Error('fixture refused');
  return outcome.proposal;
}

describe('proposalOf', () => {
  it('builds a frozen pending proposal with a content-derived id and deduped citations', () => {
    const outcome = proposalOf(
      'how many books does alice own',
      { answer: 'three books', citations: ['passage-2', 'passage-1', 'passage-2'] },
      OFFERED,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.proposal).toEqual({
      id: proposalId('how many books does alice own', 'three books'),
      question: 'how many books does alice own',
      answer: 'three books',
      citations: ['passage-2', 'passage-1'],
      status: 'pending',
    });
    expect(Object.isFrozen(outcome.proposal)).toBe(true);
    expect(Object.isFrozen(outcome.proposal.citations)).toBe(true);
    expect(outcome.proposal.id).toMatch(/^proposal-[0-9a-f]{16}$/);
  });

  it('gives the same id to the same question and answer whatever the citations are', () => {
    const first = proposalOf('q', { answer: 'a', citations: ['passage-1'] }, OFFERED);
    const second = proposalOf('q', { answer: 'a', citations: ['passage-2'] }, OFFERED);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.proposal.id).toBe(second.proposal.id);
    expect(first.proposal.citations).not.toEqual(second.proposal.citations);
  });

  it('refuses every malformed reply shape by name', () => {
    const cases: readonly [unknown, string][] = [
      [null, 'the proposer reply is not an object'],
      [42, 'the proposer reply is not an object'],
      [{ answer: '', citations: ['passage-1'] }, 'needs a non-blank string answer'],
      [{ answer: 7, citations: ['passage-1'] }, 'needs a non-blank string answer'],
      [{ answer: 'a', citations: 'passage-1' }, 'needs a citations array'],
      [{ answer: 'a', citations: [1] }, 'every citation must be a non-blank string'],
      [{ answer: 'a', citations: [''] }, 'every citation must be a non-blank string'],
    ];
    for (const [reply, detail] of cases) {
      const outcome = proposalOf('q', reply, OFFERED);
      expect(outcome.ok).toBe(false);
      if (outcome.ok) continue;
      expect(outcome.problems.map((problem) => problem.kind)).toContain('bad-reply');
      expect(outcome.problems.map((problem) => problem.detail).join(' | ')).toContain(detail);
    }
  });

  it('refuses an uncited reply and an unknown citation with their own kinds', () => {
    const uncited = proposalOf('q', { answer: 'a', citations: [] }, OFFERED);
    expect(uncited.ok).toBe(false);
    if (uncited.ok) return;
    expect(uncited.problems).toEqual([
      { kind: 'uncited', detail: 'the proposer reply cites no passage' },
    ]);
    const unknown = proposalOf('q', { answer: 'a', citations: ['passage-9'] }, OFFERED);
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.problems).toEqual([
      { kind: 'unknown-citation', detail: 'citation "passage-9" was not offered' },
    ]);
  });

  it('throws on a blank question, which is a caller mistake', () => {
    expect(() => proposalOf('  ', { answer: 'a', citations: ['passage-1'] }, OFFERED)).toThrow(
      'proposalOf needs a non-blank question',
    );
  });
});

describe('decideProposal', () => {
  it('approves and denies a pending proposal, recording actor and instant', () => {
    const approved = decideProposal(admitted(), 'approve', 'alice', '2026-12-29T00:00:00Z');
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.replay).toBe(false);
    expect(approved.proposal).toMatchObject({
      status: 'approved',
      decidedBy: 'alice',
      decidedAt: '2026-12-29T00:00:00Z',
    });
    expect(Object.isFrozen(approved.proposal)).toBe(true);
    const denied = decideProposal(admitted(), 'deny', 'bob', '2026-12-29T00:00:00Z');
    expect(denied.ok).toBe(true);
    if (!denied.ok) return;
    expect(denied.proposal.status).toBe('denied');
  });

  it('replays the same decision and refuses the opposite one', () => {
    const approved = decideProposal(admitted(), 'approve', 'alice', '2026-12-29T00:00:00Z');
    if (!approved.ok) throw new Error('fixture refused');
    const replay = decideProposal(approved.proposal, 'approve', 'carol', '2026-12-30T00:00:00Z');
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.replay).toBe(true);
    expect(replay.proposal).toBe(approved.proposal);
    const conflict = decideProposal(approved.proposal, 'deny', 'carol', '2026-12-30T00:00:00Z');
    expect(conflict.ok).toBe(false);
    if (conflict.ok) return;
    expect(conflict.problems[0]?.kind).toBe('decision-conflict');
  });

  it('refuses a bad decision, actor or instant as a field problem', () => {
    const bad = [
      [decideProposal(admitted(), 'maybe', 'alice', 'at'), 'decision must be approve or deny'],
      [decideProposal(admitted(), 'approve', '', 'at'), 'actor must be a non-blank string'],
      [decideProposal(admitted(), 'approve', 'alice', ' '), 'at must be a non-blank string'],
    ] as const;
    for (const [outcome, detail] of bad) {
      expect(outcome.ok).toBe(false);
      if (outcome.ok) continue;
      expect(outcome.problems[0]).toEqual({ kind: 'bad-field', detail });
    }
  });
});

describe('proposalCard and proposalDigest', () => {
  it('names the card an approval stands for, with the question, answer and citation tags', () => {
    const card = proposalCard(admitted());
    expect(card).toEqual({
      id: admitted().id,
      text: 'Q: how many books does alice own\nA: three books',
      tags: ['proposal', 'cited:passage-1'],
    });
    expect(Object.isFrozen(card)).toBe(true);
    expect(Object.isFrozen(card.tags)).toBe(true);
  });

  it('digests the question, answer and citations into 64 hex characters', () => {
    const digest = proposalDigest(admitted());
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(proposalDigest(admitted())).toBe(digest);
    const other = proposalOf(
      'how many books does alice own',
      { answer: 'three books', citations: ['passage-3'] },
      OFFERED,
    );
    if (!other.ok) throw new Error('fixture refused');
    expect(proposalDigest(other.proposal)).not.toBe(digest);
  });
});

describe('putProposal and decideProposalBook', () => {
  it('admits a new proposal, replays the same one and refuses a different one under a taken id', () => {
    const book = emptyProposalBook();
    expect(book).toEqual({ version: PROPOSAL_BOOK_VERSION, proposals: [] });
    const first = putProposal(book, admitted());
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.replay).toBe(false);
    expect(first.book.proposals).toEqual([admitted()]);

    const replay = putProposal(first.book, admitted());
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.replay).toBe(true);
    expect(replay.book).toBe(first.book);

    const other = proposalOf(
      'how many books does alice own',
      { answer: 'three books', citations: ['passage-2'] },
      OFFERED,
    );
    if (!other.ok) throw new Error('fixture refused');
    const conflict = putProposal(first.book, other.proposal);
    expect(conflict.ok).toBe(false);
    if (conflict.ok) return;
    expect(conflict.problems[0]?.kind).toBe('duplicate-id');
  });

  it('records a decision by id and refuses an unknown id', () => {
    const seeded = putProposal(emptyProposalBook(), admitted());
    if (!seeded.ok) throw new Error('fixture refused');
    const unknown = decideProposalBook(
      seeded.book,
      'proposal-0000000000000000',
      'approve',
      'a',
      't',
    );
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.problems[0]?.kind).toBe('unknown-proposal');

    const denied = decideProposalBook(seeded.book, admitted().id, 'deny', 'alice', 'at');
    expect(denied.ok).toBe(true);
    if (!denied.ok) return;
    expect(denied.replay).toBe(false);
    expect(denied.book.proposals[0]?.status).toBe('denied');
    expect(seeded.book.proposals[0]?.status).toBe('pending');
    const replay = decideProposalBook(denied.book, admitted().id, 'deny', 'bob', 'later');
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.replay).toBe(true);
    expect(replay.book).toBe(denied.book);
    const conflict = decideProposalBook(denied.book, admitted().id, 'approve', 'bob', 'later');
    expect(conflict.ok).toBe(false);
  });
});

describe('parseProposalBook', () => {
  function bookText(): string {
    const seeded = putProposal(emptyProposalBook(), admitted());
    if (!seeded.ok) throw new Error('fixture refused');
    const decided = decideProposalBook(seeded.book, admitted().id, 'approve', 'alice', 'at');
    if (!decided.ok) throw new Error('fixture refused');
    return serialiseProposalBook(decided.book);
  }

  it('round-trips a serialised book', () => {
    const text = bookText();
    expect(text.endsWith('\n')).toBe(true);
    expect(parseProposalBook(text)).toEqual(JSON.parse(text) as ProposalBook);
  });

  it('refuses a malformed document, version, list or entry shape by name', () => {
    const good = JSON.parse(bookText()) as {
      version: number;
      proposals: Record<string, unknown>[];
    };
    const proposal = good.proposals[0] as Record<string, unknown>;
    const withEntry = (patch: Record<string, unknown>): string =>
      JSON.stringify({ ...good, proposals: [{ ...proposal, ...patch }] });
    const cases: readonly [string, string][] = [
      ['{not json', 'proposal book is not valid JSON'],
      ['[]', 'a proposal book must be a JSON object'],
      [JSON.stringify({ ...good, version: 2 }), 'must have version 1'],
      [JSON.stringify({ ...good, proposals: {} }), 'proposals must be an array'],
      [JSON.stringify({ ...good, proposals: [7] }), 'entry 0 must be an object'],
      [withEntry({ extra: 1 }), 'has unexpected field "extra"'],
      [withEntry({ id: '' }), 'field "id" must be a non-blank string'],
      [withEntry({ question: '' }), 'field "question" must be a non-blank string'],
      [withEntry({ answer: 5 }), 'field "answer" must be a non-blank string'],
      [withEntry({ citations: 'x' }), 'field "citations" must be an array'],
      [withEntry({ citations: [1] }), 'must hold non-blank strings'],
      [withEntry({ citations: [] }), 'must cite at least one passage'],
      [withEntry({ status: 'open' }), 'field "status" must be pending, approved or denied'],
      [withEntry({ status: 'pending' }), 'is pending and must not carry a decision'],
      [
        JSON.stringify({
          ...good,
          proposals: [{ ...proposal, status: 'pending', decidedBy: 'alice' }],
        }),
        'is pending and must not carry a decision',
      ],
      [withEntry({ decidedBy: undefined }), 'needs decidedBy and decidedAt'],
      [withEntry({ decidedAt: '' }), 'needs decidedBy and decidedAt'],
      [withEntry({ id: 'proposal-0000000000000000' }), 'does not match its question and answer'],
      [JSON.stringify({ ...good, proposals: [proposal, proposal] }), 'repeats proposal id'],
    ];
    for (const [text, detail] of cases) {
      expect(() => parseProposalBook(text)).toThrow(detail);
    }
  });
});

describe('proposalComponent', () => {
  it('summarises counts and badges per proposal without their text', () => {
    const seeded = putProposal(emptyProposalBook(), admitted());
    if (!seeded.ok) throw new Error('fixture refused');
    const approved = decideProposalBook(seeded.book, admitted().id, 'approve', 'alice', 'at');
    if (!approved.ok) throw new Error('fixture refused');
    const empty = proposalComponent(emptyProposalBook());
    expect(JSON.stringify(empty)).toContain('Proposals');
    const tree = proposalComponent(approved.book);
    const text = JSON.stringify(tree);
    expect(text).toContain(admitted().id);
    expect(text).toContain('approved');
    expect(text).not.toContain('three books');
    expect(tree.kind).toBe('panel');
    expect(tree.children?.length).toBe(5);

    const second = proposalOf(
      'who owns books',
      { answer: 'alice', citations: ['passage-1'] },
      OFFERED,
    );
    if (!second.ok) throw new Error('fixture refused');
    const withPending = putProposal(approved.book, second.proposal);
    if (!withPending.ok) throw new Error('fixture refused');
    const denied = decideProposalBook(withPending.book, second.proposal.id, 'deny', 'bob', 'at');
    if (!denied.ok) throw new Error('fixture refused');
    const third = proposalOf(
      'third question',
      { answer: 'third', citations: ['passage-2'] },
      OFFERED,
    );
    if (!third.ok) throw new Error('fixture refused');
    const pendingBook = putProposal(denied.book, third.proposal);
    if (!pendingBook.ok) throw new Error('fixture refused');
    const full = proposalComponent(pendingBook.book);
    const badges = (full.children ?? [])
      .filter((child) => child.kind === 'badge')
      .map((child) => (child.props ?? {})['text']);
    expect(badges).toEqual([
      `${admitted().id}: approved`,
      `${second.proposal.id}: denied`,
      `${third.proposal.id}: pending`,
    ]);
  });
});
