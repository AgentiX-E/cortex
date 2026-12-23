/**
 * The deterministic snapshot contract: what a snapshot contains, the exact bytes its digest covers, the
 * checks that refuse a damaged snapshot, and the round trip from an empty corpus back to the same digest.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

import {
  CORPUS_SNAPSHOT_SCHEMA,
  Corpus,
  CorpusError,
  assertCorpusSnapshot,
  restoreCorpusSnapshot,
  snapshotBodyJson,
  snapshotCorpus,
  snapshotDigest,
  verifyCorpusSnapshot,
  type CorpusSnapshot,
  type SnapshotSession,
  type SnapshotTurn,
} from '../corpus.js';

const AT = 1_759_470_000_000;

function corpus(now = AT): Corpus {
  return new Corpus({ store: new SqliteStorage(), now });
}

const conversation = [
  { sessionId: 's1', ordinal: 0, text: 'I moved to Berlin in March.' },
  { sessionId: 's1', ordinal: 1, text: 'My landlord is called Anke.' },
  { sessionId: 's2', ordinal: 0, text: 'The invoice was paid late again.' },
] as const;

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('snapshotCorpus', () => {
  it('snapshots sessions in arrival order and turns in ordinal order, excluding the wall clock', async () => {
    const first = corpus(AT);
    await first.append([
      { sessionId: 's2', ordinal: 1, text: 'second turn' },
      { sessionId: 's1', ordinal: 0, text: 'first turn' },
      { sessionId: 's2', ordinal: 0, text: 'first of s2' },
    ]);
    const snap = await first.snapshot();
    expect(snap.schema).toBe(CORPUS_SNAPSHOT_SCHEMA);
    expect(snap.turnCount).toBe(3);
    expect(snap.sessions).toEqual([
      {
        sessionId: 's2',
        seq: 0,
        turns: [
          { ordinal: 0, text: 'first of s2' },
          { ordinal: 1, text: 'second turn' },
        ],
      },
      { sessionId: 's1', seq: 1, turns: [{ ordinal: 0, text: 'first turn' }] },
    ]);
    // Nothing in the snapshot carries `at`, so the same transcript at another instant has the same digest.
    expect(JSON.stringify(snap)).not.toContain('1759470000000');
    const later = corpus(AT + 86_400_000);
    await later.append(conversation);
    const reordered = corpus(AT + 5);
    await reordered.append([conversation[2], conversation[1], conversation[0]]);
    const reorderedSnap = await reordered.snapshot();
    // Arrival order is part of state: appending s2 first puts it first in the digest.
    expect(reorderedSnap.digest).not.toBe((await snapshotCorpus(later)).digest);
  });

  it('hashes the canonical JSON body with SHA-256, byte for byte', async () => {
    const c = corpus();
    await c.append(conversation);
    const snap = await c.snapshot();
    const body = snapshotBodyJson(snap);
    expect(body).toBe(
      '{"schema":1,"turnCount":3,"sessions":[{"sessionId":"s1","seq":0,"turns":[{"ordinal":0,"text":"I moved to Berlin in March."},{"ordinal":1,"text":"My landlord is called Anke."}]},{"sessionId":"s2","seq":1,"turns":[{"ordinal":0,"text":"The invoice was paid late again."}]}]}',
    );
    expect(snapshotDigest(snap)).toBe(sha256(body));
    expect(snap.digest).toBe(sha256(body));
    expect(snap.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('returns an empty snapshot with a digest for an empty corpus', async () => {
    const snap = await corpus().snapshot();
    expect(snap).toEqual({
      schema: 1,
      turnCount: 0,
      sessions: [],
      digest: sha256('{"schema":1,"turnCount":0,"sessions":[]}'),
    });
  });
});

describe('verifyCorpusSnapshot', () => {
  it('agrees with the corpus it was taken from', async () => {
    const c = corpus();
    await c.append(conversation);
    const snap = await c.snapshot();
    const check = await c.verifySnapshot(snap);
    expect(check).toEqual({
      ok: true,
      expected: snap.digest,
      actual: snap.digest,
      firstDifference: null,
    });
  });

  it('names the first differing field for every shape of difference', async () => {
    const c = corpus();
    await c.append(conversation);
    const snap = await c.snapshot();
    const first = sessionOf(snap, 0);
    const second = sessionOf(snap, 1);
    const firstTurn = turnOf(first, 0);
    const secondTurn = turnOf(first, 1);

    const sessionDifferent = {
      ...snap,
      sessions: [{ ...first, sessionId: 'other' }, second],
    };
    expect((await verifyCorpusSnapshot(c, recast(sessionDifferent))).firstDifference).toBe(
      'sessions[0].sessionId',
    );

    const fewer = { ...snap, turnCount: 2, sessions: [first] };
    expect((await verifyCorpusSnapshot(c, recast(fewer))).firstDifference).toBe('sessions[1]');

    const missingTurn = {
      ...snap,
      turnCount: 2,
      sessions: [{ ...first, turns: [firstTurn] }, second],
    };
    expect((await verifyCorpusSnapshot(c, recast(missingTurn))).firstDifference).toBe(
      'sessions[0].turns[1]',
    );

    const ordinalDifferent = {
      ...snap,
      sessions: [{ ...first, turns: [firstTurn, { ...secondTurn, ordinal: 2 }] }, second],
    };
    expect((await verifyCorpusSnapshot(c, recast(ordinalDifferent))).firstDifference).toBe(
      'sessions[0].turns[1].ordinal',
    );

    const textDifferent = {
      ...snap,
      sessions: [{ ...first, turns: [{ ...firstTurn, text: 'changed' }, secondTurn] }, second],
    };
    expect((await verifyCorpusSnapshot(c, recast(textDifferent))).firstDifference).toBe(
      'sessions[0].turns[0].text',
    );

    const extraTurn = {
      ...snap,
      turnCount: 4,
      sessions: [{ ...first, turns: [...first.turns, { ordinal: 9, text: 'extra' }] }, second],
    };
    const check = await verifyCorpusSnapshot(c, recast(extraTurn));
    expect(check.ok).toBe(false);
    expect(check.firstDifference).toBe('sessions[0].turns[2]');
  });
});

function sessionOf(snap: CorpusSnapshot, index: number): SnapshotSession {
  const value = snap.sessions[index];
  if (value === undefined) throw new Error(`missing session ${String(index)}`);
  return value;
}

function turnOf(session: SnapshotSession, index: number): SnapshotTurn {
  const value = session.turns[index];
  if (value === undefined) throw new Error(`missing turn ${String(index)}`);
  return value;
}

/** Re-sign a body so verification reaches the comparison instead of refusing the digest first. */
function recast(body: {
  schema: 1;
  turnCount: number;
  sessions: CorpusSnapshot['sessions'];
}): CorpusSnapshot {
  return { ...body, digest: snapshotDigest(body) };
}

describe('assertCorpusSnapshot', () => {
  it('refuses a value that is not an object', () => {
    expect(() => assertCorpusSnapshot(null as unknown as CorpusSnapshot)).toThrow(CorpusError);
  });

  it('refuses an unknown schema, a missing array and a missing digest', () => {
    const base = { schema: 1, turnCount: 0, sessions: [], digest: 'x' };
    expect(() => assertCorpusSnapshot({ ...base, schema: 2 } as unknown as CorpusSnapshot)).toThrow(
      /schema is 2/,
    );
    expect(() =>
      assertCorpusSnapshot({ ...base, sessions: undefined } as unknown as CorpusSnapshot),
    ).toThrow(/sessions array/);
    expect(() =>
      assertCorpusSnapshot({ ...base, digest: undefined } as unknown as CorpusSnapshot),
    ).toThrow(/sessions array/);
  });

  it('refuses duplicate or empty session ids', () => {
    const turn = { ordinal: 0, text: 'x' };
    const dup = {
      schema: 1,
      turnCount: 2,
      sessions: [
        { sessionId: 's', seq: 0, turns: [turn] },
        { sessionId: 's', seq: 1, turns: [turn] },
      ],
      digest: '',
    } as unknown as CorpusSnapshot;
    expect(() => assertCorpusSnapshot(dup)).toThrow(/duplicate sessionId/);
    const empty = {
      schema: 1,
      turnCount: 1,
      sessions: [{ sessionId: '', seq: 0, turns: [turn] }],
      digest: '',
    } as unknown as CorpusSnapshot;
    expect(() => assertCorpusSnapshot(empty)).toThrow(/duplicate sessionId/);
    const nullSession = {
      schema: 1,
      turnCount: 0,
      sessions: [null],
      digest: '',
    } as unknown as CorpusSnapshot;
    expect(() => assertCorpusSnapshot(nullSession)).toThrow(CorpusError);
  });

  it('refuses a seq that is not the arrival position', () => {
    const snap = {
      schema: 1,
      turnCount: 1,
      sessions: [{ sessionId: 's', seq: 2, turns: [{ ordinal: 0, text: 'x' }] }],
      digest: '',
    } as unknown as CorpusSnapshot;
    expect(() => assertCorpusSnapshot(snap)).toThrow(/must equal the array index/);
  });

  it('refuses a non-increasing ordinal and a turn without text', () => {
    const badOrdinal = recast({
      schema: 1,
      turnCount: 2,
      sessions: [
        {
          sessionId: 's',
          seq: 0,
          turns: [
            { ordinal: 1, text: 'a' },
            { ordinal: 1, text: 'b' },
          ],
        },
      ],
    });
    expect(() => assertCorpusSnapshot(badOrdinal)).toThrow(/increasing integer/);
    const badText = recast({
      schema: 1,
      turnCount: 1,
      sessions: [{ sessionId: 's', seq: 0, turns: [{ ordinal: 0, text: 4 as unknown as string }] }],
    });
    expect(() => assertCorpusSnapshot(badText)).toThrow(/increasing integer/);
  });

  it('refuses a turn count that disagrees with the sessions', () => {
    const snap = recast({
      schema: 1,
      turnCount: 5,
      sessions: [{ sessionId: 's', seq: 0, turns: [{ ordinal: 0, text: 'x' }] }],
    });
    expect(() => assertCorpusSnapshot(snap)).toThrow(/says 5 turns and carries 1/);
  });

  it('refuses a digest that does not match the body', () => {
    const snap = recast({
      schema: 1,
      turnCount: 1,
      sessions: [{ sessionId: 's', seq: 0, turns: [{ ordinal: 0, text: 'x' }] }],
    });
    expect(() => assertCorpusSnapshot({ ...snap, digest: '0'.repeat(64) })).toThrow(CorpusError);
    try {
      assertCorpusSnapshot({ ...snap, digest: '0'.repeat(64) });
    } catch (error) {
      expect((error as CorpusError).code).toBe('digest');
    }
  });
});

describe('restoreCorpusSnapshot', () => {
  it('restores into an empty corpus and verifies to the same digest', async () => {
    const source = corpus();
    await source.append(conversation);
    const snap = await source.snapshot();
    const target = corpus(AT + 1_000);
    const report = await restoreCorpusSnapshot(target, snap);
    expect(report).toEqual({ appended: 3, duplicates: 0 });
    expect((await target.verifySnapshot(snap)).ok).toBe(true);
  });

  it('is idempotent over a corpus that already holds the same rows', async () => {
    const c = corpus();
    await c.append(conversation);
    const snap = await c.snapshot();
    expect(await c.restore(snap)).toEqual({ appended: 0, duplicates: 3 });
  });

  it('refuses to restore different text at an existing identity', async () => {
    const c = corpus();
    await c.append(conversation);
    const snap = await c.snapshot();
    const first = sessionOf(snap, 0);
    const changed = recast({
      schema: 1,
      turnCount: 3,
      sessions: [
        {
          ...first,
          turns: [{ ordinal: 0, text: 'different' }, turnOf(first, 1)],
        },
        sessionOf(snap, 1),
      ],
    });
    await expect(c.restore(changed)).rejects.toMatchObject({ code: 'rewrite' });
  });

  it('restores an empty snapshot without appending anything', async () => {
    const c = corpus();
    expect(await c.restore(await c.snapshot())).toEqual({ appended: 0, duplicates: 0 });
  });
});
