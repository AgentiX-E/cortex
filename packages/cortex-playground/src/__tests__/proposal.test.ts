/**
 * The pure proposal module: the citation-checked reply, the content-derived id, the offered
 * evidence set, the decision transition with its optional amendment, replay and conflict rules,
 * the memory card an approval stands for, the book round-trip and the closed component summary.
 */
import { describe, expect, it } from 'vitest';

import {
  PROPOSAL_BOOK_VERSION,
  amendmentDigest,
  decideProposal,
  decideProposalBook,
  effectiveAnswer,
  effectiveCitations,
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
import { renderProposalsPage } from '../portal.js';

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

function approvedAmended(): Proposal {
  const outcome = decideProposal(admitted(), 'approve', 'alice', '2026-12-29T00:00:00Z', {
    answer: 'three books about orchids',
    citations: ['passage-2'],
  });
  if (!outcome.ok) throw new Error('fixture refused');
  return outcome.proposal;
}

describe('proposalOf', () => {
  it('builds a frozen pending proposal with a content-derived id, the offered set and deduped citations', () => {
    const outcome = proposalOf(
      'how many books does alice own',
      { answer: 'three books', citations: ['passage-2', 'passage-1', 'passage-2'] },
      ['passage-1', 'passage-2', 'passage-3', 'passage-2'],
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.proposal).toEqual({
      id: proposalId('how many books does alice own', 'three books'),
      question: 'how many books does alice own',
      answer: 'three books',
      citations: ['passage-2', 'passage-1'],
      offered: OFFERED,
      status: 'pending',
    });
    expect(Object.isFrozen(outcome.proposal)).toBe(true);
    expect(Object.isFrozen(outcome.proposal.citations)).toBe(true);
    expect(Object.isFrozen(outcome.proposal.offered)).toBe(true);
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

  it('throws on a blank question or a blank offered id, which are caller mistakes', () => {
    expect(() => proposalOf('  ', { answer: 'a', citations: ['passage-1'] }, OFFERED)).toThrow(
      'proposalOf needs a non-blank question',
    );
    expect(() =>
      proposalOf('q', { answer: 'a', citations: ['passage-1'] }, [' ', 'passage-1']),
    ).toThrow('proposalOf needs non-blank offered passage ids');
  });

  it('records an expiry instant when given one and refuses one it cannot parse', () => {
    const expiring = proposalOf('q', { answer: 'a', citations: ['passage-1'] }, OFFERED, {
      expiresAt: '2026-12-30T00:00:00Z',
    });
    expect(expiring.ok).toBe(true);
    if (!expiring.ok) return;
    expect(expiring.proposal.expiresAt).toBe('2026-12-30T00:00:00Z');
    expect(() =>
      proposalOf('q', { answer: 'a', citations: ['passage-1'] }, OFFERED, { expiresAt: 'nope' }),
    ).toThrow('proposalOf needs an ISO-8601 expiresAt instant when given one');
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

describe('decideProposal with an approval edit', () => {
  it('records an amended answer and citations beside the original, with editor, instant and digest', () => {
    const outcome = decideProposal(admitted(), 'approve', 'alice', '2026-12-29T00:00:00Z', {
      answer: 'three books about orchids',
      citations: ['passage-2'],
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.replay).toBe(false);
    expect(outcome.proposal.answer).toBe('three books');
    expect(outcome.proposal.citations).toEqual(['passage-1']);
    expect(outcome.proposal.amendment).toEqual({
      answer: 'three books about orchids',
      citations: ['passage-2'],
      editedBy: 'alice',
      editedAt: '2026-12-29T00:00:00Z',
      digest: amendmentDigest('three books about orchids', ['passage-2']),
    });
    expect(outcome.proposal.amendment?.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.isFrozen(outcome.proposal)).toBe(true);
    expect(Object.isFrozen(outcome.proposal.amendment)).toBe(true);
    expect(Object.isFrozen(outcome.proposal.amendment?.citations)).toBe(true);
    expect(effectiveAnswer(outcome.proposal)).toBe('three books about orchids');
    expect(effectiveCitations(outcome.proposal)).toEqual(['passage-2']);
  });

  it('dedupes amended citations keeping the first occurrence and re-cites any offered passage', () => {
    const outcome = decideProposal(admitted(), 'approve', 'alice', 'at', {
      citations: ['passage-3', 'passage-2', 'passage-3'],
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.proposal.amendment).toMatchObject({
      answer: 'three books',
      citations: ['passage-3', 'passage-2'],
    });
  });

  it('treats an edit that changes nothing as a plain approval without an amendment', () => {
    const unchanged = decideProposal(admitted(), 'approve', 'alice', 'at', {
      answer: 'three books',
      citations: ['passage-1'],
    });
    expect(unchanged.ok).toBe(true);
    if (!unchanged.ok) return;
    expect('amendment' in unchanged.proposal).toBe(false);
    const empty = decideProposal(admitted(), 'approve', 'alice', 'at', {});
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    expect('amendment' in empty.proposal).toBe(false);
  });

  it('refuses every malformed edit by name and records nothing', () => {
    const cases: readonly [unknown, string, string][] = [
      ['three books', 'bad-field', 'an amendment must be an object'],
      [{ headline: 'x' }, 'bad-field', 'amendment has unexpected field "headline"'],
      [{ answer: '  ' }, 'bad-field', 'an amendment answer must be a non-blank string'],
      [{ answer: 7 }, 'bad-field', 'an amendment answer must be a non-blank string'],
      [{ citations: 'passage-1' }, 'bad-field', 'amendment citations must be an array'],
      [{ citations: [1] }, 'bad-field', 'every amended citation must be a non-blank string'],
      [{ citations: [''] }, 'bad-field', 'every amended citation must be a non-blank string'],
      [{ citations: ['passage-9'] }, 'unknown-citation', 'citation "passage-9" was not offered'],
      [{ citations: [] }, 'uncited', 'an amendment must cite at least one passage'],
      [
        { answer: 'edited', citations: [] },
        'uncited',
        'an amendment must cite at least one passage',
      ],
    ];
    for (const [edit, kind, detail] of cases) {
      const outcome = decideProposal(admitted(), 'approve', 'alice', 'at', edit);
      expect(outcome.ok).toBe(false);
      if (outcome.ok) continue;
      expect(outcome.problems[0]?.kind).toBe(kind);
      expect(outcome.problems[0]?.detail).toBe(detail);
    }
  });

  it('refuses a changed edit on a denial but accepts an unchanged one', () => {
    const changed = decideProposal(admitted(), 'deny', 'bob', 'at', { answer: 'two books' });
    expect(changed.ok).toBe(false);
    if (changed.ok) return;
    expect(changed.problems[0]).toEqual({
      kind: 'bad-field',
      detail: 'a denial cannot carry an amendment',
    });
    const unchanged = decideProposal(admitted(), 'deny', 'bob', 'at', {
      answer: 'three books',
      citations: ['passage-1'],
    });
    expect(unchanged.ok).toBe(true);
    if (!unchanged.ok) return;
    expect(unchanged.proposal.status).toBe('denied');
    expect('amendment' in unchanged.proposal).toBe(false);
  });

  it('replays an amended approval only with the same effective content and refuses another answer', () => {
    const approved = approvedAmended();
    const same = decideProposal(approved, 'approve', 'carol', 'later', {
      answer: 'three books about orchids',
      citations: ['passage-2'],
    });
    expect(same.ok).toBe(true);
    if (!same.ok) return;
    expect(same.replay).toBe(true);
    expect(same.proposal).toBe(approved);

    const bare = decideProposal(approved, 'approve', 'carol', 'later');
    expect(bare.ok).toBe(false);
    if (bare.ok) return;
    expect(bare.problems[0]).toEqual({
      kind: 'decision-conflict',
      detail: `proposal "${approved.id}" was approved with a different answer`,
    });

    const other = decideProposal(approved, 'approve', 'carol', 'later', {
      answer: 'four books',
    });
    expect(other.ok).toBe(false);
    if (other.ok) return;
    expect(other.problems[0]?.kind).toBe('decision-conflict');

    const opposite = decideProposal(approved, 'deny', 'carol', 'later');
    expect(opposite.ok).toBe(false);
    if (opposite.ok) return;
    expect(opposite.problems[0]?.kind).toBe('decision-conflict');
  });

  it('refuses an edit on replay of a plain approval', () => {
    const approved = decideProposal(admitted(), 'approve', 'alice', 'at');
    if (!approved.ok) throw new Error('fixture refused');
    const replay = decideProposal(approved.proposal, 'approve', 'bob', 'later', {
      answer: 'three books about orchids',
    });
    expect(replay.ok).toBe(false);
    if (replay.ok) return;
    expect(replay.problems[0]?.kind).toBe('decision-conflict');
  });
});

function expiringWithExpiry(): Proposal {
  const outcome = proposalOf('q', { answer: 'a', citations: ['passage-1'] }, OFFERED, {
    expiresAt: '2026-12-30T00:00:00Z',
  });
  if (!outcome.ok) throw new Error('fixture refused');
  return outcome.proposal;
}

describe('decideProposal with an expiry', () => {
  function expiring(): Proposal {
    const outcome = proposalOf('q', { answer: 'a', citations: ['passage-1'] }, OFFERED, {
      expiresAt: '2026-12-30T00:00:00Z',
    });
    if (!outcome.ok) throw new Error('fixture refused');
    return outcome.proposal;
  }

  it('decides before the expiry and refuses at or after it', () => {
    const early = decideProposal(expiring(), 'approve', 'alice', '2026-12-29T23:59:59Z');
    expect(early.ok).toBe(true);
    for (const at of ['2026-12-30T00:00:00Z', '2026-12-30T00:00:01Z']) {
      const late = decideProposal(expiring(), 'approve', 'alice', at);
      expect(late.ok).toBe(false);
      if (late.ok) continue;
      expect(late.problems).toEqual([
        {
          kind: 'expired',
          detail: `proposal "${expiring().id}" expired at 2026-12-30T00:00:00Z`,
        },
      ]);
    }
  });

  it('refuses a late denial and still replays a decision already recorded', () => {
    const lateDeny = decideProposal(expiring(), 'deny', 'alice', '2026-12-30T00:00:00Z');
    expect(lateDeny.ok).toBe(false);
    const decided = decideProposal(expiring(), 'approve', 'alice', '2026-12-29T12:00:00Z');
    if (!decided.ok) throw new Error('fixture refused');
    const replay = decideProposal(decided.proposal, 'approve', 'alice', '2026-12-31T00:00:00Z');
    expect(replay).toMatchObject({ ok: true, replay: true });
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
    // The asked change set is the original proposal: an amendment does not move its digest.
    expect(proposalDigest(approvedAmended())).toBe(digest);
  });

  it('writes an amended card from the effective answer with the amended tag and citations', () => {
    const card = proposalCard(approvedAmended());
    expect(card).toEqual({
      id: approvedAmended().id,
      text: 'Q: how many books does alice own\nA: three books about orchids',
      tags: ['proposal', 'amended', 'cited:passage-2'],
    });
    expect(amendmentDigest('three books about orchids', ['passage-2'])).toMatch(/^[0-9a-f]{64}$/);
    expect(amendmentDigest('three books about orchids', ['passage-2'])).not.toBe(
      amendmentDigest('three books', ['passage-2']),
    );
  });
});

describe('putProposal and decideProposalBook', () => {
  it('replays a re-ask that only carries a later expiry and keeps the stored expiry', () => {
    const early = proposalOf('q', { answer: 'a', citations: ['passage-1'] }, OFFERED, {
      expiresAt: '2026-12-30T00:00:00Z',
    });
    const later = proposalOf('q', { answer: 'a', citations: ['passage-1'] }, OFFERED, {
      expiresAt: '2027-01-01T00:00:00Z',
    });
    if (!early.ok || !later.ok) throw new Error('fixture refused');
    const seeded = putProposal(emptyProposalBook(), early.proposal);
    if (!seeded.ok) throw new Error('fixture refused');
    const again = putProposal(seeded.book, later.proposal);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.replay).toBe(true);
    expect(again.book).toBe(seeded.book);
    expect(again.proposal.expiresAt).toBe('2026-12-30T00:00:00Z');

    const other = proposalOf('q', { answer: 'a', citations: ['passage-2'] }, OFFERED);
    if (!other.ok) throw new Error('fixture refused');
    expect(putProposal(seeded.book, other.proposal)).toMatchObject({ ok: false });
  });

  it('replays a decided and amended proposal by comparing its whole record, expiry aside', () => {
    const decided = decideProposal(
      expiringWithExpiry(),
      'approve',
      'alice',
      '2026-12-29T00:00:00Z',
      {
        answer: 'a',
        citations: ['passage-2'],
      },
    );
    if (!decided.ok) throw new Error('fixture refused');
    const seeded = putProposal(emptyProposalBook(), decided.proposal);
    if (!seeded.ok) throw new Error('fixture refused');
    const again = putProposal(seeded.book, decided.proposal);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.replay).toBe(true);
    expect(again.book).toBe(seeded.book);
  });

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

  it('round-trips a serialised book with and without an amendment', () => {
    const text = bookText();
    expect(text.endsWith('\n')).toBe(true);
    expect(parseProposalBook(text)).toEqual(JSON.parse(text) as ProposalBook);

    const seeded = putProposal(emptyProposalBook(), admitted());
    if (!seeded.ok) throw new Error('fixture refused');
    const amended = decideProposalBook(seeded.book, admitted().id, 'approve', 'alice', 'at', {
      answer: 'three books about orchids',
      citations: ['passage-2'],
    });
    if (!amended.ok) throw new Error('fixture refused');
    const parsed = parseProposalBook(serialiseProposalBook(amended.book));
    expect(parsed.proposals[0]).toEqual(amended.book.proposals[0]);
    expect(parsed.proposals[0]?.amendment).toMatchObject({
      answer: 'three books about orchids',
      citations: ['passage-2'],
      editedBy: 'alice',
      editedAt: 'at',
    });
    expect(parsed.proposals[0]?.amendment?.digest).toBe(
      amendmentDigest('three books about orchids', ['passage-2']),
    );
  });

  it('refuses a malformed document, version, list or entry shape by name', () => {
    const good = JSON.parse(bookText()) as {
      version: number;
      proposals: Record<string, unknown>[];
    };
    const proposal = good.proposals[0] as Record<string, unknown>;
    const withEntry = (patch: Record<string, unknown>): string =>
      JSON.stringify({ ...good, proposals: [{ ...proposal, ...patch }] });
    const amendment = {
      answer: 'three books about orchids',
      citations: ['passage-2'],
      editedBy: 'alice',
      editedAt: 'at',
      digest: amendmentDigest('three books about orchids', ['passage-2']),
    };
    const withAmendment = (patch: Record<string, unknown>): string =>
      withEntry({ amendment: { ...amendment, ...patch } });
    const cases: readonly [string, string][] = [
      ['{not json', 'proposal book is not valid JSON'],
      ['[]', 'a proposal book must be a JSON object'],
      [JSON.stringify({ ...good, version: 2 }), 'must have version 3'],
      [JSON.stringify({ ...good, proposals: {} }), 'proposals must be an array'],
      [JSON.stringify({ ...good, proposals: [7] }), 'entry 0 must be an object'],
      [withEntry({ extra: 1 }), 'has unexpected field "extra"'],
      [withEntry({ expiresAt: 'tomorrow' }), 'field "expiresAt" must be an ISO-8601 instant'],
      [withEntry({ expiresAt: '' }), 'field "expiresAt" must be an ISO-8601 instant'],
      [withEntry({ id: '' }), 'field "id" must be a non-blank string'],
      [withEntry({ question: '' }), 'field "question" must be a non-blank string'],
      [withEntry({ answer: 5 }), 'field "answer" must be a non-blank string'],
      [withEntry({ offered: 'x' }), 'field "offered" must be an array'],
      [withEntry({ offered: [1] }), 'field "offered" must hold non-blank strings'],
      [
        withEntry({ offered: ['passage-1', 'passage-2', 'passage-1'] }),
        'field "offered" repeats passage "passage-1"',
      ],
      [
        withEntry({ offered: ['passage-2', 'passage-3'] }),
        'cites "passage-1" which was not offered',
      ],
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
    expect(parseProposalBook(withEntry({ amendment })).proposals[0]?.amendment).toEqual(amendment);
    expect(
      parseProposalBook(withEntry({ expiresAt: '2026-12-30T00:00:00Z' })).proposals[0]?.expiresAt,
    ).toBe('2026-12-30T00:00:00Z');

    const amendmentCases: readonly [string, string][] = [
      [
        withEntry({ status: 'pending', decidedBy: undefined, decidedAt: undefined, amendment }),
        'is pending and must not carry an amendment',
      ],
      [
        withEntry({ status: 'denied', decidedAt: 'at', amendment }),
        'is denied and must not carry an amendment',
      ],
      [withEntry({ amendment: 'x' }), 'field "amendment" must be an object'],
      [withAmendment({ extra: 1 }), 'amendment has unexpected field "extra"'],
      [withAmendment({ answer: ' ' }), 'amendment answer must be a non-blank string'],
      [withAmendment({ citations: 'passage-2' }), 'amendment citations must be an array'],
      [withAmendment({ citations: [1] }), 'amendment citations must hold non-blank strings'],
      [
        withAmendment({ citations: ['passage-9'] }),
        'amendment cites "passage-9" which was not offered',
      ],
      [withAmendment({ citations: [] }), 'amendment must cite at least one passage'],
      [
        withAmendment({ citations: ['passage-2', 'passage-2'] }),
        'amendment citations must not repeat "passage-2"',
      ],
      [withAmendment({ editedBy: '' }), 'amendment needs editedBy and editedAt'],
      [withAmendment({ editedAt: undefined }), 'amendment needs editedBy and editedAt'],
      [
        withAmendment({ digest: '0'.repeat(64) }),
        'amendment digest does not match its answer and citations',
      ],
      [
        withAmendment({
          answer: 'three books',
          citations: ['passage-1'],
          digest: amendmentDigest('three books', ['passage-1']),
        }),
        'amendment repeats the original answer and citations',
      ],
    ];
    for (const [text, detail] of amendmentCases) {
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
    expect(tree.children?.length).toBe(6);
    const metrics = (tree.children ?? [])
      .filter((child) => child.kind === 'metric')
      .map((child) => [child.props?.['label'], child.props?.['value']]);
    expect(metrics).toEqual([
      ['proposals', '1'],
      ['pending', '0'],
      ['approved', '1'],
      ['amended', '0'],
      ['denied', '0'],
    ]);

    const amendedBook = putProposal(emptyProposalBook(), approvedAmended());
    if (!amendedBook.ok) throw new Error('fixture refused');
    const amendedTree = proposalComponent(amendedBook.book);
    expect(
      (amendedTree.children ?? []).find(
        (child) => child.kind === 'metric' && child.props?.['label'] === 'amended',
      )?.props?.['value'],
    ).toBe('1');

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

describe('renderProposalsPage', () => {
  it('defaults to showing the decision form when no decide flag is passed', () => {
    const seeded = putProposal(emptyProposalBook(), admitted());
    if (!seeded.ok) throw new Error('fixture refused');
    const html = renderProposalsPage(seeded.book, false);
    expect(html).toContain(`action="/proposals/${admitted().id}/decisions"`);
    expect(html).toContain('A denial cannot carry an edit.');
  });

  it('prints the expiry and replaces the decision form once it has passed', () => {
    const sealed = proposalOf('q', { answer: 'a', citations: ['passage-1'] }, OFFERED, {
      expiresAt: '2026-12-30T00:00:00Z',
    });
    if (!sealed.ok) throw new Error('fixture refused');
    const seeded = putProposal(emptyProposalBook(), sealed.proposal);
    if (!seeded.ok) throw new Error('fixture refused');

    const undated = renderProposalsPage(seeded.book, false);
    expect(undated).toContain('Expires at 2026-12-30T00:00:00Z');
    expect(undated).toContain('action="/proposals/');

    const open = renderProposalsPage(seeded.book, false, true, '2026-12-29T12:00:00Z');
    expect(open).toContain('Expires at 2026-12-30T00:00:00Z');
    expect(open).not.toContain('— expired');
    expect(open).toContain('action="/proposals/');

    const past = renderProposalsPage(seeded.book, false, true, '2026-12-30T00:00:00Z');
    expect(past).toContain('Expires at 2026-12-30T00:00:00Z — expired');
    expect(past).toContain(
      'This proposal expired at 2026-12-30T00:00:00Z and can no longer be decided.',
    );
    expect(past).not.toContain('action="/proposals/');
  });
});
