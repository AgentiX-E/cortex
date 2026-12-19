/**
 * Governance over stored facts: who owns a record, which version it is, and who may read it.
 *
 * ## What this suite is for
 *
 * `DisclosureSession` answers the boundary question -- where a row may live and which task may read
 * it -- and the competitor table names the question it did not answer against Memory Hub governance
 * (ownership, version, permission). The unit half pins each derived field and each permission arm;
 * the session half drives a real SQLite boundary from "they said it" through promotion to erasure
 * and reads what governance reports at each step.
 *
 * ## Why the store is real SQLite here too
 *
 * Because governance reads what the writer wrote, and a stubbed store would let the two agree on a
 * shape the product never produces. The version counter is exercised end to end: admission is 1,
 * confirmation is 2, and after erasure the id is not a record at all.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { ERASURE_TOKEN } from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';
import { DisclosureSession } from '../disclosure/session.js';
import { governanceOf, mayRead } from '../disclosure/governance.js';

const START = 1_700_000_000_000;

/** A sentence no rule claims, so it becomes a card and a promotion has something to confirm. */
const DEFERRED = 'I moved to Berlin in March and now I work at Acme on the payments team.';

/** A sentence the rule table already reads as shareable. */
const SHAREABLE = 'We decided the roadmap moves to Q3 at the review.';

type GovernanceRow = Parameters<typeof mayRead>[0];

function record(overrides: Partial<GovernanceRow> & { id: string }): GovernanceRow {
  return {
    owner: 'alice',
    version: 1,
    scope: 'private',
    state: 'live',
    ...overrides,
  };
}

describe('governanceOf', () => {
  it('names who owns a row, which version it is, where it lives and whether it still answers', () => {
    const records = governanceOf([
      { id: 'b', visibility: 'shared', owner: 'alice', version: 3 },
      { id: 'a', visibility: 'private', owner: 'alice', version: 1, stale: true },
    ]);

    expect(records).toEqual([
      { id: 'a', owner: 'alice', version: 1, scope: 'private', state: 'stale' },
      { id: 'b', owner: 'alice', version: 3, scope: 'shared', state: 'live' },
    ]);
  });

  it('reads a row written before the fields existed as version one with no owner', () => {
    expect(governanceOf([{ id: 'old', visibility: 'private' }])).toEqual([
      { id: 'old', owner: undefined, version: 1, scope: 'private', state: 'live' },
    ]);
  });

  it('refuses to invent an owner or a version from a value of the wrong shape', () => {
    const records = governanceOf([
      { id: 'blank', owner: '   ', version: 0, visibility: 'everywhere' },
      { id: 'typed', owner: 42, version: '2', visibility: 7, stale: 'yes' },
      { id: 'fractional', version: 2.5 },
    ]);

    expect(records).toEqual([
      { id: 'blank', owner: undefined, version: 1, scope: 'private', state: 'live' },
      { id: 'fractional', owner: undefined, version: 1, scope: 'private', state: 'live' },
      { id: 'typed', owner: undefined, version: 1, scope: 'private', state: 'live' },
    ]);
  });

  it('skips values that are not rows carrying a string id', () => {
    expect(governanceOf([null, 'text', 12, { id: 7 }, { id: 'ok' }])).toEqual([
      { id: 'ok', owner: undefined, version: 1, scope: 'private', state: 'live' },
    ]);
  });

  it('keeps the newest version when a partial promotion left a row in both stores', () => {
    const records = governanceOf([
      { id: 'dup', visibility: 'private', owner: 'alice', version: 1 },
      { id: 'dup', visibility: 'shared', owner: 'alice', version: 2 },
    ]);

    expect(records).toEqual([
      { id: 'dup', owner: 'alice', version: 2, scope: 'shared', state: 'live' },
    ]);
  });

  it('keeps the first row on a version tie, which is the owner copy the read side prefers', () => {
    const records = governanceOf([
      { id: 'dup', visibility: 'private', owner: 'alice', version: 2 },
      { id: 'dup', visibility: 'shared', owner: 'alice', version: 2 },
    ]);

    expect(records).toEqual([
      { id: 'dup', owner: 'alice', version: 2, scope: 'private', state: 'live' },
    ]);
  });
});

describe('mayRead', () => {
  it('lets an owner read a private record only through a private task', () => {
    const own = record({ id: 'p' });
    expect(mayRead(own, { principal: 'alice', task: 'private' })).toBe(true);
    expect(mayRead(own, { principal: 'alice', task: 'shared' })).toBe(false);
    expect(mayRead(own, { principal: 'bob', task: 'private' })).toBe(false);
  });

  it('lets any shared task read a shared record, and its owner through either task', () => {
    const shared = record({ id: 's', scope: 'shared', version: 2 });
    expect(mayRead(shared, { principal: 'bob', task: 'shared' })).toBe(true);
    expect(mayRead(shared, { principal: 'alice', task: 'private' })).toBe(true);
    expect(mayRead(shared, { principal: 'bob', task: 'private' })).toBe(false);
  });

  it('denies a private record with no recorded owner, whichever task asks', () => {
    const unowned = record({ id: 'u', owner: undefined });
    expect(mayRead(unowned, { principal: 'alice', task: 'private' })).toBe(false);
    expect(mayRead(unowned, { principal: 'alice', task: 'shared' })).toBe(false);
  });

  it('still lets a shared record be read when its owner was never recorded', () => {
    const anonymous = record({ id: 's', owner: undefined, scope: 'shared' });
    expect(mayRead(anonymous, { principal: 'bob', task: 'shared' })).toBe(true);
    expect(mayRead(anonymous, { principal: 'bob', task: 'private' })).toBe(false);
  });
});

const open: { storage: SqliteStorage; dir: string }[] = [];

function tempStores(): { private: SqliteStorage; shared: SqliteStorage; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-governance-'));
  const priv = new SqliteStorage({ filename: join(dir, 'private.db') });
  const shrd = new SqliteStorage({ filename: join(dir, 'shared.db') });
  open.push({ storage: priv, dir }, { storage: shrd, dir });
  return { private: priv, shared: shrd, dir };
}

function session(owner?: string): DisclosureSession {
  const stores = tempStores();
  return new DisclosureSession({
    private: stores.private,
    shared: stores.shared,
    now: () => START,
    ...(owner === undefined ? {} : { owner }),
  });
}

afterEach(async () => {
  for (const entry of open.splice(0)) {
    await entry.storage.close().catch(() => undefined);
    rmSync(entry.dir, { recursive: true, force: true });
  }
});

describe('the session governance surface', () => {
  it('stamps the owner the session was opened for and answers who may read the record', async () => {
    const disclosure = session('alice');
    await disclosure.say(DEFERRED, { id: 'g1' });

    expect(await disclosure.governance()).toEqual([
      { id: 'g1', owner: 'alice', version: 1, scope: 'private', state: 'live' },
    ]);

    expect(await disclosure.canRead('g1', { principal: 'alice', task: 'private' })).toBe(true);
    expect(await disclosure.canRead('g1', { principal: 'bob', task: 'private' })).toBe(false);
    expect(await disclosure.canRead('g1', { principal: 'bob', task: 'shared' })).toBe(false);
    expect(await disclosure.canRead('unknown', { principal: 'alice', task: 'private' })).toBe(
      false,
    );
  });

  it('moves the version when a confirmation promotes the record and widens who may read it', async () => {
    const disclosure = session('alice');
    await disclosure.say(DEFERRED, { id: 'g2' });
    await disclosure.accept('g2');

    expect(await disclosure.governance()).toEqual([
      { id: 'g2', owner: 'alice', version: 2, scope: 'shared', state: 'live' },
    ]);

    expect(await disclosure.canRead('g2', { principal: 'bob', task: 'shared' })).toBe(true);
    expect(await disclosure.canRead('g2', { principal: 'bob', task: 'private' })).toBe(false);
    expect(await disclosure.canRead('g2', { principal: 'alice', task: 'private' })).toBe(true);
  });

  it('reports a shareable sentence as shared from admission, at version one', async () => {
    const disclosure = session('alice');
    await disclosure.say(SHAREABLE, { id: 'g3' });

    expect(await disclosure.governance()).toEqual([
      { id: 'g3', owner: 'alice', version: 1, scope: 'shared', state: 'live' },
    ]);
    expect(await disclosure.canRead('g3', { principal: 'bob', task: 'shared' })).toBe(true);
  });

  it('drops an erased id from governance, because an erased row is not a record', async () => {
    const disclosure = session('alice');
    await disclosure.say(DEFERRED, { id: 'g4' });
    await disclosure.accept('g4');
    await disclosure.forget('g4', { acknowledge: ERASURE_TOKEN, reason: 'user-request' });

    expect(await disclosure.governance()).toEqual([]);
    expect(await disclosure.canRead('g4', { principal: 'alice', task: 'private' })).toBe(false);
  });

  it('leaves the owner unstated when the session was opened without one, and fails closed', async () => {
    const disclosure = session();
    await disclosure.say(DEFERRED, { id: 'g5' });

    expect(await disclosure.governance()).toEqual([
      { id: 'g5', owner: undefined, version: 1, scope: 'private', state: 'live' },
    ]);
    expect(await disclosure.canRead('g5', { principal: 'alice', task: 'private' })).toBe(false);
  });

  it('refuses a blank owner instead of recording an empty name on every row it admits', () => {
    expect(() => session('   ')).toThrow(TypeError);
  });
});
