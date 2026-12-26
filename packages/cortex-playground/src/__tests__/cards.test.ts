import { describe, expect, it } from 'vitest';

import {
  CARD_REPLICA_VERSION,
  emptyCardReplica,
  forgetCard,
  mergeCardReplicas,
  parseCardReplica,
  parseCardReplicaText,
  putCard,
  serialiseCardReplica,
} from '../cards.js';
import type { CardReplica, MemoryCard } from '../cards.js';

const T1 = '2026-12-26T00:00:00Z';
const T2 = '2026-12-26T01:00:00Z';
const T3 = '2026-12-26T02:00:00Z';

function put(
  replica: CardReplica,
  id: string,
  text: string,
  tags: string[],
  at: string,
): CardReplica {
  const outcome = putCard(replica, { id, text, tags }, at);
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.problems));
  return outcome.replica;
}

function forget(replica: CardReplica, id: string, at: string): CardReplica {
  const outcome = forgetCard(replica, id, at);
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.problems));
  return outcome.replica;
}

function cardOf(replica: CardReplica, id: string): MemoryCard {
  const card = replica.cards.find((one) => one.id === id);
  if (card === undefined) throw new Error(`no card ${id}`);
  return card;
}

function plain(card: MemoryCard): Record<string, unknown> {
  return { ...card };
}

describe('emptyCardReplica', () => {
  it('starts at version 1 with no cards and refuses an invalid replica name', () => {
    expect(emptyCardReplica('server')).toEqual({
      version: CARD_REPLICA_VERSION,
      replica: 'server',
      cards: [],
    });
    expect(() => emptyCardReplica('')).toThrow(/replica id/);
    expect(() => emptyCardReplica('has space')).toThrow(/replica id/);
    expect(() => emptyCardReplica('<x>')).toThrow(/replica id/);
  });
});

describe('putCard', () => {
  it('creates a card with a Lamport stamp and its first seen entry, keeping ids sorted', () => {
    let replica = emptyCardReplica('alpha');
    replica = put(replica, 'zeta', 'second note', ['work', 'idea'], T1);
    replica = put(replica, 'alpha', 'first note', [], T2);
    expect(replica.cards.map((card) => card.id)).toEqual(['alpha', 'zeta']);
    const first = cardOf(replica, 'alpha');
    expect(plain(first)).toEqual({
      id: 'alpha',
      text: 'first note',
      tags: [],
      createdAt: T2,
      updatedAt: T2,
      stamp: { counter: 2, replica: 'alpha' },
      seen: { alpha: 2 },
      deleted: false,
    });
    const second = cardOf(replica, 'zeta');
    expect(second.stamp).toEqual({ counter: 1, replica: 'alpha' });
    expect(second.tags).toEqual(['work', 'idea']);
  });

  it('edits a live card in place, keeps createdAt and bumps the counter and seen entry', () => {
    let replica = put(emptyCardReplica('alpha'), 'alpha', 'first note', ['a'], T1);
    replica = put(replica, 'alpha', 'edited note', ['b'], T2);
    const card = cardOf(replica, 'alpha');
    expect(card.text).toBe('edited note');
    expect(card.createdAt).toBe(T1);
    expect(card.updatedAt).toBe(T2);
    expect(card.stamp).toEqual({ counter: 2, replica: 'alpha' });
    expect(card.seen).toEqual({ alpha: 2 });
  });

  it('resurrects a tombstone on write with the original createdAt and the new stamp', () => {
    let replica = put(emptyCardReplica('alpha'), 'alpha', 'forgotten note', [], T1);
    replica = forget(replica, 'alpha', T2);
    replica = put(replica, 'alpha', 'back again', ['restored'], T3);
    const card = cardOf(replica, 'alpha');
    expect(card.deleted).toBe(false);
    expect(card.text).toBe('back again');
    expect(card.createdAt).toBe(T1);
    expect(card.updatedAt).toBe(T3);
    expect(card.stamp).toEqual({ counter: 3, replica: 'alpha' });
    expect(card.seen).toEqual({ alpha: 3 });
  });

  it('refuses every malformed draft by name and reports all problems at once', () => {
    const replica = emptyCardReplica('alpha');
    expect(putCard(replica, 'nope', T1)).toEqual({
      ok: false,
      problems: [{ kind: 'bad-field', detail: 'a card write must be an object' }],
    });
    expect(putCard(replica, {}, T1)).toEqual({
      ok: false,
      problems: [
        { kind: 'bad-field', detail: 'id must match [A-Za-z0-9][A-Za-z0-9._:-]*' },
        { kind: 'bad-field', detail: 'text must be a non-blank string' },
        { kind: 'bad-field', detail: 'tags must be an array of non-blank strings' },
      ],
    });
    expect(putCard(replica, { id: 'a', text: 'x', tags: [], extra: true }, T1)).toEqual({
      ok: false,
      problems: [{ kind: 'bad-field', detail: 'unexpected field "extra"' }],
    });
    expect(putCard(replica, { id: 'a', text: 'x', tags: ['a', 'a'] }, T1)).toEqual({
      ok: false,
      problems: [{ kind: 'bad-field', detail: 'tags must not repeat "a"' }],
    });
    expect(putCard(replica, { id: 'a', text: 'x', tags: ['a', ' '] }, T1)).toEqual({
      ok: false,
      problems: [{ kind: 'bad-field', detail: 'tags must be an array of non-blank strings' }],
    });
    expect(putCard(replica, { id: 'a', text: 'x', tags: ['a'] }, 'not-a-date')).toEqual({
      ok: false,
      problems: [{ kind: 'bad-field', detail: 'at must be an ISO-8601 instant' }],
    });
    expect(putCard(replica, 'nope', 'not-a-date')).toEqual({
      ok: false,
      problems: [
        { kind: 'bad-field', detail: 'a card write must be an object' },
        { kind: 'bad-field', detail: 'at must be an ISO-8601 instant' },
      ],
    });
  });
});

describe('forgetCard', () => {
  it('replaces a live card with a scrubbed tombstone that keeps its version lineage', () => {
    let replica = put(emptyCardReplica('alpha'), 'alpha', 'private note', ['secret'], T1);
    const outcome = forgetCard(replica, 'alpha', T2);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.replay).toBe(false);
    replica = outcome.replica;
    const tombstone = cardOf(replica, 'alpha');
    expect(plain(tombstone)).toEqual({
      id: 'alpha',
      text: '',
      tags: [],
      createdAt: T1,
      updatedAt: T2,
      stamp: { counter: 2, replica: 'alpha' },
      seen: { alpha: 2 },
      deleted: true,
    });
  });

  it('replays a repeated forget on the same replica object without bumping the version', () => {
    let replica = put(emptyCardReplica('alpha'), 'alpha', 'private note', [], T1);
    replica = forget(replica, 'alpha', T2);
    const again = forgetCard(replica, 'alpha', T3);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.replay).toBe(true);
    expect(again.replica).toBe(replica);
    expect(again.card).toBe(cardOf(replica, 'alpha'));
    expect(again.card.updatedAt).toBe(T2);
  });

  it('refuses an invalid id, an invalid instant and an unknown card by name', () => {
    const replica = put(emptyCardReplica('alpha'), 'alpha', 'note', [], T1);
    expect(forgetCard(replica, '', T1)).toEqual({
      ok: false,
      problems: [{ kind: 'bad-field', detail: 'id must match [A-Za-z0-9][A-Za-z0-9._:-]*' }],
    });
    expect(forgetCard(replica, 7, 'bad')).toEqual({
      ok: false,
      problems: [
        { kind: 'bad-field', detail: 'id must match [A-Za-z0-9][A-Za-z0-9._:-]*' },
        { kind: 'bad-field', detail: 'at must be an ISO-8601 instant' },
      ],
    });
    expect(forgetCard(replica, 'missing', T1)).toEqual({
      ok: false,
      problems: [{ kind: 'unknown-card', detail: 'no card has id "missing"' }],
    });
  });
});

describe('parse and serialise', () => {
  it('round-trips a replica through stable JSON and sorts cards and seen keys', () => {
    let replica = put(emptyCardReplica('alpha'), 'b', 'second', ['x'], T1);
    replica = put(replica, 'a', 'first', [], T2);
    const text = serialiseCardReplica(replica);
    expect(text.endsWith('\n')).toBe(true);
    expect(text.indexOf('"a"')).toBeLessThan(text.indexOf('"b"'));
    expect(parseCardReplicaText(text)).toEqual(replica);
    expect(serialiseCardReplica(parseCardReplicaText(text))).toBe(text);
  });

  it('sorts cards read from an unsorted snapshot and keeps empty card lists', () => {
    const parsed = parseCardReplica({
      version: 1,
      replica: 'alpha',
      cards: [
        {
          id: 'b',
          text: 'second',
          tags: [],
          createdAt: T1,
          updatedAt: T1,
          stamp: { counter: 1, replica: 'alpha' },
          seen: { alpha: 1 },
          deleted: false,
        },
        {
          id: 'a',
          text: '',
          tags: [],
          createdAt: T1,
          updatedAt: T2,
          stamp: { counter: 2, replica: 'alpha' },
          seen: { alpha: 2 },
          deleted: true,
        },
      ],
    });
    expect(parsed.cards.map((card) => card.id)).toEqual(['a', 'b']);
    expect(parsed.cards[0]?.deleted).toBe(true);
    expect(parseCardReplica({ version: 1, replica: 'alpha', cards: [] }).cards).toEqual([]);
  });

  it('refuses non-JSON text by name', () => {
    expect(() => parseCardReplicaText('{oops')).toThrow('card replica is not valid JSON');
  });

  it('refuses every malformed replica shape by name', () => {
    expect(() => parseCardReplica(null)).toThrow('a card replica must be an object');
    expect(() => parseCardReplica({ version: 1, replica: 'a', cards: [], extra: 1 })).toThrow(
      'a card replica has unexpected field "extra"',
    );
    expect(() => parseCardReplica({ version: 2, replica: 'a', cards: [] })).toThrow(
      'a card replica must have version 1',
    );
    expect(() => parseCardReplica({ version: 1, replica: '', cards: [] })).toThrow(
      'a card replica needs a replica id',
    );
    expect(() => parseCardReplica({ version: 1, replica: 'a', cards: {} })).toThrow(
      'card replica cards must be an array',
    );
    expect(() => parseCardReplica({ version: 1, replica: 'a', cards: [null] })).toThrow(
      'card 0 must be an object',
    );
    const base = {
      id: 'a',
      text: 'note',
      tags: [],
      createdAt: T1,
      updatedAt: T1,
      stamp: { counter: 1, replica: 'alpha' },
      seen: { alpha: 1 },
      deleted: false,
    };
    const one = (overrides: Record<string, unknown>) =>
      parseCardReplica({ version: 1, replica: 'alpha', cards: [{ ...base, ...overrides }] });
    expect(() => one({ extra: true })).toThrow('card 0 has unexpected field "extra"');
    expect(() => one({ id: 'has space' })).toThrow('card 0 id must match');
    expect(() => one({ deleted: 'no' })).toThrow('card 0 deleted must be a boolean');
    expect(() => one({ text: ' ' })).toThrow('card 0 text must be a non-blank string');
    expect(() => one({ tags: 'no' })).toThrow('card 0 tags must be an array of non-blank strings');
    expect(() => one({ tags: [' '] })).toThrow('card 0 tags must be an array of non-blank strings');
    expect(() => one({ tags: ['a', 'a'] })).toThrow('card 0 tags must not repeat "a"');
    expect(() => one({ createdAt: 'never' })).toThrow(
      'card 0 createdAt must be an ISO-8601 instant',
    );
    expect(() => one({ updatedAt: 5 })).toThrow('card 0 updatedAt must be an ISO-8601 instant');
    expect(() => one({ stamp: 'no' })).toThrow('card 0 stamp must be an object');
    expect(() => one({ stamp: { counter: 1, replica: 'a', extra: 1 } })).toThrow(
      'card 0 stamp has unexpected field "extra"',
    );
    expect(() => one({ stamp: { counter: 0, replica: 'a' } })).toThrow(
      'card 0 stamp must hold a positive counter and a replica id',
    );
    expect(() => one({ stamp: { counter: 1, replica: '' } })).toThrow(
      'card 0 stamp must hold a positive counter and a replica id',
    );
    expect(() => one({ seen: [] })).toThrow(
      'card 0 seen must map replica ids to positive counters',
    );
    expect(() => one({ seen: { 'bad key': 1 } })).toThrow(
      'card 0 seen must map replica ids to positive counters',
    );
    expect(() => one({ seen: { alpha: 0 } })).toThrow(
      'card 0 seen must map replica ids to positive counters',
    );
    expect(() => one({ deleted: true })).toThrow(
      'card 0 is deleted but still carries text or tags',
    );
    expect(() => one({ deleted: true, text: '', tags: ['x'] })).toThrow(
      'card 0 is deleted but still carries text or tags',
    );
    expect(one({ deleted: true, text: '', tags: [] }).cards[0]?.deleted).toBe(true);
    expect(() =>
      parseCardReplica({
        version: 1,
        replica: 'alpha',
        cards: [base, { ...base }],
      }),
    ).toThrow('card replica repeats id "a"');
  });
});

describe('mergeCardReplicas', () => {
  it('refuses two replicas with the same name', () => {
    const one = emptyCardReplica('same');
    expect(() => mergeCardReplicas(one, one)).toThrow(
      'a merge needs two distinct replica ids, got "same" on both sides',
    );
  });

  it('copies cards only one side holds and leaves identical cards in sync', () => {
    let local = put(emptyCardReplica('local'), 'shared', 'same words', ['t'], T1);
    local = put(local, 'mine', 'only here', [], T1);
    let remote = put(emptyCardReplica('remote'), 'shared', 'same words', ['t'], T1);
    remote = put(remote, 'yours', 'only there', [], T1);
    const merged = mergeCardReplicas(local, remote);
    expect(merged.report).toEqual({
      appliedToLocal: ['yours'],
      appliedToRemote: ['mine'],
      inSync: ['shared'],
      conflicts: [],
    });
    expect(merged.local.cards).toEqual(merged.remote.cards);
    expect(merged.local.cards.map((card) => card.id)).toEqual(['mine', 'shared', 'yours']);
  });

  it('takes the side whose seen vector dominates, in both directions', () => {
    const base = put(emptyCardReplica('local'), 'c', 'base', [], T1);
    const remoteBase = parseCardReplica({
      ...base,
      replica: 'remote',
    });
    expect(remoteBase.cards[0]?.text).toBe('base');
    // Remote started as a copy of local and then edited it: its vector dominates.
    const remoteEdited = put(remoteBase, 'c', 'remote edit', [], T2);
    const forward = mergeCardReplicas(base, remoteEdited);
    expect(forward.report.appliedToLocal).toEqual(['c']);
    expect(forward.report.appliedToRemote).toEqual([]);
    expect(forward.report.conflicts).toEqual([]);
    expect(forward.local.cards[0]?.text).toBe('remote edit');
    // The reverse direction: local dominates a remote that lagged behind.
    const backward = mergeCardReplicas(remoteEdited, base);
    expect(backward.report.appliedToLocal).toEqual([]);
    expect(backward.report.appliedToRemote).toEqual(['c']);
    expect(backward.remote.cards[0]?.text).toBe('remote edit');
    expect(backward.local.cards).toEqual(backward.remote.cards);
  });

  it('reports concurrent edits as a conflict and resolves by newer counter', () => {
    const local = put(emptyCardReplica('local'), 'c', 'local words', [], T1);
    const remote = put(emptyCardReplica('remote'), 'c', 'remote words', [], T1);
    // Different replica ids with equal counter: the lexicographically greater replica wins.
    const tied = mergeCardReplicas(local, remote);
    expect(tied.report.conflicts).toHaveLength(1);
    const swapped = mergeCardReplicas(remote, local);
    expect(swapped.report.conflicts[0]?.winner).toEqual({ counter: 1, replica: 'remote' });
    expect(swapped.local.cards[0]?.text).toBe('remote words');
    expect(tied.report.conflicts[0]?.resolution).toBe('newer-stamp');
    expect(tied.report.conflicts[0]?.winner).toEqual({ counter: 1, replica: 'remote' });
    expect(tied.local.cards).toEqual(tied.remote.cards);
    expect(tied.local.cards[0]?.text).toBe('remote words');
    // A higher counter wins regardless of the replica name.
    let ahead = put(emptyCardReplica('aaa'), 'c', 'early', [], T1);
    ahead = put(ahead, 'c', 'later', [], T2);
    const other = put(emptyCardReplica('zzz'), 'c', 'other', [], T1);
    const settled = mergeCardReplicas(other, ahead);
    expect(settled.report.conflicts[0]?.winner).toEqual({ counter: 2, replica: 'aaa' });
    expect(settled.local.cards[0]?.text).toBe('later');
    expect(settled.remote.cards[0]?.text).toBe('later');
    const reversed = mergeCardReplicas(ahead, other);
    expect(reversed.report.conflicts[0]?.winner).toEqual({ counter: 2, replica: 'aaa' });
    expect(reversed.report.appliedToRemote).toEqual(['c']);
    expect(reversed.local.cards[0]?.text).toBe('later');
  });

  it('lets a tombstone win a concurrent edit, whichever side forgot the card', () => {
    let local = put(emptyCardReplica('aaa'), 'c', 'words', [], T1);
    local = forget(local, 'c', T2);
    const remote = put(emptyCardReplica('zzz'), 'c', 'still here', [], T3);
    const first = mergeCardReplicas(local, remote);
    expect(first.report.conflicts[0]?.resolution).toBe('delete-wins');
    expect(first.report.conflicts[0]?.winner).toEqual({ counter: 2, replica: 'aaa' });
    expect(first.report.appliedToLocal).toEqual([]);
    expect(first.report.appliedToRemote).toEqual(['c']);
    expect(first.local.cards[0]?.deleted).toBe(true);
    expect(first.local.cards[0]?.text).toBe('');
    expect(first.remote.cards[0]?.deleted).toBe(true);
    // Swapped sides: the tombstone now lives on the remote argument.
    const second = mergeCardReplicas(remote, local);
    expect(second.report.appliedToLocal).toEqual(['c']);
    expect(second.report.appliedToRemote).toEqual([]);
    expect(second.local.cards[0]?.deleted).toBe(true);
    expect(second.remote.cards[0]?.deleted).toBe(true);
  });

  it('settles an identical-stamp disagreement by canonical content order symmetrically', () => {
    const carved = (replica: string, text: string): CardReplica => ({
      version: 1,
      replica,
      cards: [
        {
          id: 'c',
          text,
          tags: [],
          createdAt: T1,
          updatedAt: T1,
          stamp: { counter: 1, replica: 'same' },
          seen: { same: 1 },
          deleted: false,
        },
      ],
    });
    const left = carved('left', 'alpha');
    const right = carved('right', 'beta');
    const forward = mergeCardReplicas(left, right);
    expect(forward.report.conflicts[0]?.resolution).toBe('content-order');
    expect(forward.local.cards[0]?.text).toBe('alpha');
    const backward = mergeCardReplicas(right, left);
    expect(backward.local.cards[0]?.text).toBe('alpha');
    expect(backward.remote.cards[0]?.text).toBe('alpha');
  });

  it('is idempotent after convergence', () => {
    let local = put(emptyCardReplica('local'), 'c', 'a', [], T1);
    local = put(local, 'd', 'b', [], T1);
    let remote = put(emptyCardReplica('remote'), 'c', 'a', [], T1);
    remote = put(remote, 'e', 'c', [], T1);
    const merged = mergeCardReplicas(local, remote);
    const again = mergeCardReplicas(merged.local, merged.remote);
    expect(again.report.appliedToLocal).toEqual([]);
    expect(again.report.appliedToRemote).toEqual([]);
    expect(again.report.conflicts).toEqual([]);
    expect(again.report.inSync).toEqual(['c', 'd', 'e']);
    expect(again.local.cards).toEqual(merged.local.cards);
  });

  it('reports a concurrent conflict on both sides without losing the loser copy', () => {
    const local = put(emptyCardReplica('local'), 'c', 'mine', [], T1);
    const remote = put(emptyCardReplica('remote'), 'c', 'theirs', [], T1);
    const merged = mergeCardReplicas(local, remote);
    const conflict = merged.report.conflicts[0];
    expect(conflict?.local.text).toBe('mine');
    expect(conflict?.remote.text).toBe('theirs');
    expect(conflict?.id).toBe('c');
  });
});
