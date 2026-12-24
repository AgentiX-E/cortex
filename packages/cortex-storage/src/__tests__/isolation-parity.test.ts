/**
 * Isolation across every backend: the same scoped rows, the same filters, one answer.
 *
 * The defect this guards against is not a wrong score but a leak: a backend that ignores the
 * `isolation` predicate returns other teams' rows, and a backend that treats scope-less rows as
 * matching returns rows written before scopes existed. Both are asserted here as "the key set
 * equals the scoped set", never as a spot check on one key.
 */

import { describe, expect, it } from 'vitest';
import { newDb } from 'pg-mem';
import type { IsolationContext, Storage } from '@agentix-e/cortex-core';

import { MemoryStorage } from '../storage/memory.js';
import { PgStorage, ensurePgSchema } from '../storage/pg.js';
import { SqlStorage } from '../storage/sql-storage.js';
import { SqliteStorage } from '../storage/sqlite.js';
import {
  createBetterSqliteEngine,
  createNodeSqliteEngine,
  hasNodeSqlite,
  sessionFor,
} from './support/sql-engines.js';

type Arm = { name: string; storage: Storage; done: () => Promise<void> };

const TEAM_A: IsolationContext = {
  teamId: 'team-a',
  userId: 'u1',
  agentId: 'a1',
  sessionId: 's1',
  taskId: 't1',
};

const TEAM_A_U2: IsolationContext = {
  teamId: 'team-a',
  userId: 'u2',
  agentId: 'a2',
  sessionId: 's2',
  taskId: 't2',
};

const TEAM_B: IsolationContext = {
  teamId: 'team-b',
  userId: 'u1',
  agentId: 'a1',
  sessionId: 's1',
};

async function buildArms(): Promise<Arm[]> {
  const sqlite = new SqliteStorage({ filename: ':memory:' });
  const engine = hasNodeSqlite() ? createNodeSqliteEngine() : createBetterSqliteEngine();
  const sql = new SqlStorage(sessionFor(engine));

  const db = newDb();
  const pool = new (db.adapters.createPg().Pool)() as never;
  await ensurePgSchema(pool as never);
  const pg = new PgStorage({ pool: pool as never });

  const memory = new MemoryStorage();

  return [
    { name: 'sqlite', storage: sqlite, done: () => sqlite.close() },
    { name: 'sql', storage: sql, done: () => sql.close() },
    { name: 'postgres(pg-mem)', storage: pg, done: () => pg.close() },
    { name: 'memory', storage: memory, done: () => memory.close() },
  ];
}

async function seed(storage: Storage): Promise<void> {
  await storage.put('facts', 'a1', { key: 'a1' }, { scope: TEAM_A });
  await storage.put('facts', 'a2', { key: 'a2' }, { scope: TEAM_A_U2 });
  await storage.put('facts', 'b1', { key: 'b1' }, { scope: TEAM_B });
  await storage.put('facts', 'legacy', { key: 'legacy' });
}

async function keysOf(
  storage: Storage,
  predicate: Parameters<Storage['query']>[1],
): Promise<string[]> {
  const rows = await storage.query<{ key: string }>('facts', predicate);
  return rows.map((row) => row.key).sort();
}

describe('isolation: four backends, one boundary', () => {
  it('returns only rows whose scope matches the filter', async () => {
    const arms = await buildArms();
    try {
      for (const arm of arms) await seed(arm.storage);

      const cases: {
        name: string;
        predicate: Parameters<Storage['query']>[1];
        expected: string[];
      }[] = [
        {
          name: 'team only',
          predicate: { isolation: { teamId: 'team-a' } },
          expected: ['a1', 'a2'],
        },
        {
          name: 'team and user',
          predicate: { isolation: { teamId: 'team-a', userId: 'u2' } },
          expected: ['a2'],
        },
        {
          name: 'user across teams',
          predicate: { isolation: { userId: 'u1' } },
          expected: ['a1', 'b1'],
        },
        {
          name: 'agent and session',
          predicate: { isolation: { agentId: 'a1', sessionId: 's1' } },
          expected: ['a1', 'b1'],
        },
        { name: 'task', predicate: { isolation: { taskId: 't1' } }, expected: ['a1'] },
        { name: 'unknown team', predicate: { isolation: { teamId: 'nope' } }, expected: [] },
      ];

      for (const { name, predicate, expected } of cases) {
        for (const arm of arms) {
          expect(await keysOf(arm.storage, predicate), `${name} at ${arm.name}`).toEqual(expected);
        }
      }
    } finally {
      for (const arm of arms) await arm.done();
    }
  });

  it('hides legacy rows by default and returns them when explicitly included', async () => {
    const arms = await buildArms();
    try {
      for (const arm of arms) await seed(arm.storage);
      for (const arm of arms) {
        expect(await keysOf(arm.storage, { isolation: { teamId: 'team-a' } })).toEqual([
          'a1',
          'a2',
        ]);
        expect(
          await keysOf(arm.storage, {
            isolation: { teamId: 'team-a' },
            includeLegacy: true,
          }),
        ).toEqual(['a1', 'a2', 'legacy']);
      }
    } finally {
      for (const arm of arms) await arm.done();
    }
  });

  it('combines isolation with tags and prefix', async () => {
    const arms = await buildArms();
    try {
      for (const arm of arms) {
        await arm.storage.put(
          'facts',
          'scope:x',
          { key: 'scope:x' },
          { scope: TEAM_A, tags: ['keep'] },
        );
        await arm.storage.put(
          'facts',
          'scope:y',
          { key: 'scope:y' },
          { scope: TEAM_B, tags: ['keep'] },
        );
        await arm.storage.put('facts', 'other', { key: 'other' }, { scope: TEAM_A });
        expect(
          await keysOf(arm.storage, {
            keyPrefix: 'scope:',
            tags: ['keep'],
            isolation: { teamId: 'team-a' },
          }),
        ).toEqual(['scope:x']);
      }
    } finally {
      for (const arm of arms) await arm.done();
    }
  });

  it('moves a row to its new scope when the same key is rewritten', async () => {
    const arms = await buildArms();
    try {
      for (const arm of arms) {
        await arm.storage.put('facts', 'k', { key: 'k' }, { scope: TEAM_A });
        await arm.storage.put('facts', 'k', { key: 'k' }, { scope: TEAM_B });
        expect(await keysOf(arm.storage, { isolation: { teamId: 'team-a' } })).toEqual([]);
        expect(await keysOf(arm.storage, { isolation: { teamId: 'team-b' } })).toEqual(['k']);
      }
    } finally {
      for (const arm of arms) await arm.done();
    }
  });

  it('refuses an invalid write scope and an empty filter on every backend', async () => {
    const arms = await buildArms();
    try {
      for (const arm of arms) {
        await expect(
          arm.storage.put(
            'facts',
            'k',
            { v: 1 },
            {
              scope: { userId: '', agentId: 'a', sessionId: 's' },
            },
          ),
        ).rejects.toThrow(/userId/);
        await expect(arm.storage.query('facts', { isolation: {} })).rejects.toThrow(/isolation/);
      }
    } finally {
      for (const arm of arms) await arm.done();
    }
  });

  it('applies the same boundary inside a transaction where the backend supports one', async () => {
    const arms = await buildArms();
    try {
      for (const arm of arms) {
        if (arm.name === 'memory') continue;
        if (arm.name === 'postgres(pg-mem)') {
          // pg-mem's pool transaction support is exercised in predicate-parity; the SQLite paths
          // cover the transactional write path here.
          continue;
        }
        await arm.storage.transaction(async (tx) => {
          await tx.put('facts', 'tx', { key: 'tx' }, { scope: TEAM_A });
        });
        expect(await keysOf(arm.storage, { isolation: { teamId: 'team-a' } })).toEqual(['tx']);
      }
    } finally {
      for (const arm of arms) await arm.done();
    }
  });
});

describe('SqlStorage: a table from before isolation is migrated and its rows are legacy', () => {
  it('adds the scope columns and reads old rows as legacy', async () => {
    const engine = createBetterSqliteEngine();
    engine.exec(`
      CREATE TABLE kv (
        table_name TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '[]',
        expires_at INTEGER,
        PRIMARY KEY (table_name, key)
      );
      INSERT INTO kv (table_name, key, value, tags) VALUES ('facts', 'old', '{"key":"old"}', '[]');
    `);
    const storage = new SqlStorage(sessionFor(engine));
    try {
      await storage.put('facts', 'new', { key: 'new' }, { scope: TEAM_A });
      expect(await keysOf(storage, { isolation: { teamId: 'team-a' } })).toEqual(['new']);
      expect(
        await keysOf(storage, { isolation: { teamId: 'team-a' }, includeLegacy: true }),
      ).toEqual(['new', 'old']);
    } finally {
      await storage.close();
    }
  });
});
