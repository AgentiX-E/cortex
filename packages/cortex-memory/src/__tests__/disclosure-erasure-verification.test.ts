/**
 * Verifiable erasure closure: ask the record and the store separately whether the erasure held.
 *
 * ## What this suite is for
 *
 * `forget()` returns an {@link ErasureRecord} -- a receipt whose counts were measured during the
 * erasure. A receipt is a claim by the code that performed the act; the closure this round closes is
 * an **independent re-measurement** the person or auditor can run afterwards: is the record closed,
 * are the fact rows gone from both stores, and if the person hands back the wording they asked to
 * forget, does any declared surface -- or any attached eraser -- still hold a copy of it?
 *
 * ## Why real SQLite and a real memo
 *
 * `residueOf` and `erasureVerificationOf` are pinned as pure functions below. The session half drives
 * two real SQLite files and a real `EmbeddingMemo`, because the failure being guarded against is a
 * boundary that reports a clean store while a surface it was never handed still holds the sentence
 * -- a stub would have agreed with the code on the shape of that leak.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  EmbeddingMemo,
  ERASURE_TOKEN,
  ExtractionCache,
  MemoryEmbeddingCacheStore,
  RELEASE_TOKEN,
  type ErasureRecord,
} from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';
import { DisclosureSession } from '../disclosure/session.js';
import {
  erasureVerificationOf,
  residueOf,
  type ErasureVerification,
} from '../disclosure/erasure-verification.js';

const START = 1_700_000_000_000;

/** A deferral: no rule claims it, so it becomes a card and a confirmation promotes it. */
const SECRET = 'Falcon is the code name for the Helix Bio acquisition.';

/** Rule-claimed and private, so the only door out is `release`, which leaves a second copy. */
const HEALTH = 'I have been diagnosed with a condition I have not told anyone at work about.';

/** A sentence that is never erased: the control that a probe can find something when it is there. */
const UNRELATED = 'The invoice for the bicycle repair was paid late again.';

const completed: ErasureRecord = {
  id: 's1',
  reason: 'user-request',
  acknowledged: ERASURE_TOKEN,
  requestedAt: START,
  completedAt: START,
  removed: {
    facts: 1,
    cards: 1,
    releases: 0,
    vectors: 0,
    turns: 0,
    atoms: 0,
    summaries: 0,
    profiles: 0,
  },
};

const open: { storage: SqliteStorage; dir: string }[] = [];

function stores(): {
  private: SqliteStorage;
  shared: SqliteStorage;
  dir: string;
  paths: [string, string];
} {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-verify-erasure-'));
  const priv = new SqliteStorage({ filename: join(dir, 'private.db') });
  const shrd = new SqliteStorage({ filename: join(dir, 'shared.db') });
  open.push({ storage: priv, dir }, { storage: shrd, dir });
  return {
    private: priv,
    shared: shrd,
    dir,
    paths: [join(dir, 'private.db'), join(dir, 'shared.db')],
  };
}

afterEach(async () => {
  for (const entry of open.splice(0)) {
    await entry.storage.close().catch(() => undefined);
    rmSync(entry.dir, { recursive: true, force: true });
  }
});

describe('residueOf', () => {
  it('counts every occurrence of the wording in every string a value holds, ignoring case', () => {
    const rows = [
      { text: 'The Falcon flies at dawn', nested: { turns: ['a falcon, then FALCON again'] } },
      { id: 'row-2', count: 3, live: true, nothing: null },
    ];

    expect(residueOf(rows, 'Falcon')).toBe(3);
    expect(residueOf(rows, 'pelican')).toBe(0);
  });

  it('refuses an empty wording, which would be a substring of every row', () => {
    expect(() => residueOf([], '')).toThrow(TypeError);
  });
});

describe('erasureVerificationOf', () => {
  it('reads an absent record as not recorded and never as erased', () => {
    expect(erasureVerificationOf({ id: 'ghost', record: undefined, facts: 2, copies: 0 })).toEqual({
      id: 'ghost',
      state: 'not-recorded',
      facts: 2,
      copies: 0,
      clean: false,
    });
  });

  it('reads an open record as incomplete, however few rows remain', () => {
    const record: ErasureRecord = { ...completed, completedAt: null };
    expect(erasureVerificationOf({ id: 's1', record, facts: 0, copies: 0 })).toEqual({
      id: 's1',
      state: 'incomplete',
      facts: 0,
      copies: 0,
      clean: false,
    });
  });

  it('is clean only when the record is closed, no fact row remains and no copy was found', () => {
    expect(erasureVerificationOf({ id: 's1', record: completed, facts: 0, copies: 0 })).toEqual({
      id: 's1',
      state: 'erased',
      facts: 0,
      copies: 0,
      clean: true,
    });
    // Without wording to look for the check is structural only, and says so by leaving `copies` out.
    const structural = erasureVerificationOf({ id: 's1', record: completed, facts: 0 });
    expect(structural).toEqual({ id: 's1', state: 'erased', facts: 0, clean: true });
    expect('copies' in structural).toBe(false);
  });

  it('is not clean while a fact row or a copy of the wording remains', () => {
    expect(erasureVerificationOf({ id: 's1', record: completed, facts: 1, copies: 0 }).clean).toBe(
      false,
    );
    expect(erasureVerificationOf({ id: 's1', record: completed, facts: 0, copies: 2 }).clean).toBe(
      false,
    );
  });
});

describe('verifyErasure through the session', () => {
  it('answers a stored sentence, then its erasure, and keeps answering after a restart', async () => {
    const parts = stores();
    const first = new DisclosureSession({
      private: parts.private,
      shared: parts.shared,
      now: () => START,
    });
    await first.say(SECRET, { id: 's1' });

    const before = await first.verifyErasure('s1', { text: SECRET });
    expect(before).toEqual({
      id: 's1',
      state: 'not-recorded',
      facts: 1,
      // Three copies of the sentence are in the stores before the erasure -- the fact row, the card's
      // text and the card's source text -- so a probe that found nothing afterwards would be a broken
      // probe rather than a clean store.
      copies: 3,
      clean: false,
    });
    expect(Array.isArray(await first.erasures())).toBe(true);

    const erased = await first.forget('s1', { acknowledge: ERASURE_TOKEN, reason: 'user-request' });
    expect(erased.record.completedAt).toBe(START);

    const after = await first.verifyErasure('s1', { text: SECRET });
    expect(after).toEqual({ id: 's1', state: 'erased', facts: 0, copies: 0, clean: true });

    await parts.private.close();
    await parts.shared.close();
    const reopenedPrivate = new SqliteStorage({ filename: parts.paths[0] });
    const reopenedShared = new SqliteStorage({ filename: parts.paths[1] });
    open.push(
      { storage: reopenedPrivate, dir: parts.dir },
      { storage: reopenedShared, dir: parts.dir },
    );
    const second = new DisclosureSession({
      private: reopenedPrivate,
      shared: reopenedShared,
      now: () => START,
    });
    expect(await second.verifyErasure('s1', { text: SECRET })).toEqual({
      id: 's1',
      state: 'erased',
      facts: 0,
      copies: 0,
      clean: true,
    });
  });

  it('counts a fact that had crossed the boundary, and finds nothing after both copies are erased', async () => {
    const parts = stores();
    const session = new DisclosureSession({
      private: parts.private,
      shared: parts.shared,
      now: () => START,
    });
    const said = await session.say(HEALTH, { id: 'h1' });
    expect(said.card).toBe(null);
    await session.release('h1', { acknowledge: RELEASE_TOKEN });

    // `release` moved the row across the boundary rather than copying it, so one fact row exists -- in
    // the shared store -- beside the release record that keeps the wording for the override audit.
    const before = await session.verifyErasure('h1', { text: HEALTH });
    expect(before).toEqual({
      id: 'h1',
      state: 'not-recorded',
      facts: 1,
      copies: 2,
      clean: false,
    });

    await session.forget('h1', { acknowledge: ERASURE_TOKEN, reason: 'retention-policy' });

    expect(await session.verifyErasure('h1', { text: HEALTH })).toEqual({
      id: 'h1',
      state: 'erased',
      facts: 0,
      copies: 0,
      clean: true,
    });
    // The structural check alone still closes the question of the rows, with no wording offered.
    const structural = await session.verifyErasure('h1');
    expect(structural).toEqual({ id: 'h1', state: 'erased', facts: 0, clean: true });
    expect('copies' in structural).toBe(false);
  });

  it('reports an open record as incomplete when an erasure stopped before closing', async () => {
    const parts = stores();
    // The state a crash between `begin` and `complete` leaves: the record exists with `completedAt: null`
    // and the rows are still there. Written directly because no session method produces a half erasure.
    await parts.private.put('erasures', 'crash', {
      id: 'crash',
      reason: 'user-request',
      acknowledged: ERASURE_TOKEN,
      requestedAt: START,
      completedAt: null,
      removed: {
        facts: 0,
        cards: 0,
        releases: 0,
        vectors: 0,
        turns: 0,
        atoms: 0,
        summaries: 0,
        profiles: 0,
      },
    });
    const session = new DisclosureSession({
      private: parts.private,
      shared: parts.shared,
      now: () => START,
    });

    expect(await session.verifyErasure('crash')).toEqual({
      id: 'crash',
      state: 'incomplete',
      facts: 0,
      clean: false,
    });
  });

  it('finds wording that another stored sentence still holds, so the probe is not vacuous', async () => {
    const parts = stores();
    const session = new DisclosureSession({
      private: parts.private,
      shared: parts.shared,
      now: () => START,
    });
    await session.say(SECRET, { id: 's1' });
    await session.say(UNRELATED, { id: 'keep' });
    await session.forget('s1', { acknowledge: ERASURE_TOKEN, reason: 'user-request' });

    const probe = await session.verifyErasure('s1', { text: UNRELATED });
    expect(probe).toEqual({ id: 's1', state: 'erased', facts: 0, copies: 1, clean: false });
  });

  it('counts the copies an attached eraser still holds, and is clean once they are gone', async () => {
    const parts = stores();
    const store = new MemoryEmbeddingCacheStore();
    const memo = new EmbeddingMemo((texts) => Promise.resolve(texts.map(() => [1, 2, 3])), {
      store,
    });
    const cache = new ExtractionCache();
    cache.put(SECRET, 'triage-proposer/v4', [
      { text: 'The acquisition has a code name.', start: 0, end: 34, verbatim: false },
    ]);
    const session = new DisclosureSession({
      private: parts.private,
      shared: parts.shared,
      now: () => START,
      vectors: memo,
      atoms: {
        forget: (texts: readonly string[]) => cache.forget(texts),
        held: (texts: readonly string[]) => cache.held(texts),
      },
    });

    await session.say(SECRET, { id: 's1' });
    await memo.embed([SECRET]);
    expect(memo.held([SECRET])).toBe(1);

    // Before the erasure the wording is in the three row copies, the memo and the extraction memo.
    const before = await session.verifyErasure('s1', { text: SECRET });
    expect(before.copies).toBe(5);
    expect(before.clean).toBe(false);

    await session.forget('s1', { acknowledge: ERASURE_TOKEN, reason: 'user-request' });

    expect(await session.verifyErasure('s1', { text: SECRET })).toEqual({
      id: 's1',
      state: 'erased',
      facts: 0,
      copies: 0,
      clean: true,
    });
  });

  it('catches a closed record whose cache was never handed to the erasing boundary', async () => {
    const parts = stores();
    const store = new MemoryEmbeddingCacheStore();
    const memo = new EmbeddingMemo((texts) => Promise.resolve(texts.map(() => [1, 2, 3])), {
      store,
    });
    const forgetting = new DisclosureSession({
      private: parts.private,
      shared: parts.shared,
      now: () => START,
    });
    await forgetting.say(SECRET, { id: 's1' });
    await memo.embed([SECRET]);
    // No `vectors` option: the rows and the record close, and the memo nobody handed over keeps its entry.
    await forgetting.forget('s1', { acknowledge: ERASURE_TOKEN, reason: 'user-request' });

    const auditing = new DisclosureSession({
      private: parts.private,
      shared: parts.shared,
      now: () => START,
      vectors: memo,
    });
    // The eraser is addressed by the exact text it keyed on, so the whole sentence is what finds it.
    const verdict: ErasureVerification = await auditing.verifyErasure('s1', { text: SECRET });
    expect(verdict).toEqual({ id: 's1', state: 'erased', facts: 0, copies: 1, clean: false });
  });
});
