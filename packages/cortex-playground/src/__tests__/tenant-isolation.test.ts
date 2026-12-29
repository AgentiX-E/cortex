/**
 * Tenant isolation of the durable portal state: two authenticated tenants sharing one server keep
 * their memory cards and approval queues in separate files, so a listing or a decision in one
 * tenant can neither read nor answer the other tenant's records.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openCardFile, openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { PortalAuth } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const HASH = 'a'.repeat(64);
const AUTH: PortalAuth = {
  credentials: [
    { user: 'alice', password: 'pw', tenant: 'acme' },
    { user: 'bob', password: 'pw', tenant: 'globex' },
  ],
};

function basic(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`;
}

function tile(): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'write value gate',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: true, d4: true },
    site: 'packages/cortex-playground/src/node/server.ts',
  };
}

const roots: string[] = [];
const servers: RunningPlayground[] = [];

async function serve(): Promise<{
  url: string;
  cardFile: string;
  queueFile: string;
}> {
  const root = mkdtempSync(join(tmpdir(), 'cortex-tenant-'));
  roots.push(root);
  const cardFile = join(root, 'cards.json');
  const queueFile = join(root, 'queue.json');
  const server = await startPlaygroundServer({
    tiles: [tile()],
    approvalKey: 'tenant-test-key',
    store: openQueueFile(queueFile),
    cards: openCardFile(cardFile),
    auth: AUTH,
    now: () => '2026-12-26T05:00:00Z',
  });
  servers.push(server);
  return { url: server.url, cardFile, queueFile };
}

afterEach(async () => {
  while (servers.length > 0) await (servers.pop() as RunningPlayground).close();
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

function postJson(url: string, user: string, body: unknown, path: string): Promise<Response> {
  return fetch(`${url}${path}`, {
    method: 'POST',
    headers: { authorization: basic(user, 'pw'), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function get(url: string, user: string, path: string): Promise<Response> {
  return fetch(`${url}${path}`, { headers: { authorization: basic(user, 'pw') } });
}

function ask(threadId: string): Record<string, unknown> {
  return {
    interruptId: 'ask-1',
    threadId,
    runId: 'run-1',
    changeSetHash: HASH,
    reason: 'merge the change set',
    openedAt: '2026-12-26T00:00:00Z',
  };
}

describe('tenant isolation of portal state', () => {
  it('keeps memory cards in separate replicas per tenant', async () => {
    const { url, cardFile } = await serve();
    const created = await postJson(
      url,
      'alice',
      { id: 'note-1', text: 'alice note', tags: [] },
      '/api/cards',
    );
    expect(created.status).toBe(200);
    const bobBefore = (await (await get(url, 'bob', '/api/cards')).json()) as {
      replica: { cards: unknown[] };
    };
    expect(bobBefore.replica.cards).toEqual([]);

    expect(
      (await postJson(url, 'bob', { id: 'note-1', text: 'bob note', tags: [] }, '/api/cards'))
        .status,
    ).toBe(200);
    const aliceAfter = (await (await get(url, 'alice', '/api/cards')).json()) as {
      replica: { cards: { id: string; text: string }[] };
    };
    expect(aliceAfter.replica.cards).toEqual([
      expect.objectContaining({ id: 'note-1', text: 'alice note' }),
    ]);
    const alicePage = await (await get(url, 'alice', '/cards')).text();
    expect(alicePage).toContain('alice note');
    expect(alicePage).not.toContain('bob note');

    expect((await postJson(url, 'alice', { id: 'note-1' }, '/api/cards/forget')).status).toBe(200);
    const bobAfter = (await (await get(url, 'bob', '/api/cards')).json()) as {
      replica: { cards: { id: string; text: string; deleted: boolean }[] };
    };
    expect(bobAfter.replica.cards).toEqual([
      expect.objectContaining({ id: 'note-1', text: 'bob note', deleted: false }),
    ]);
    expect(openCardFile(cardFile).read().cards).toEqual([]);
  });

  it('keeps approval queues separate and refuses a cross-tenant decision as unknown', async () => {
    const { url, queueFile } = await serve();
    expect((await postJson(url, 'alice', ask('thread-a'), '/api/approvals')).status).toBe(200);
    const bobList = (await (await get(url, 'bob', '/api/approvals')).json()) as {
      entries: unknown[];
    };
    expect(bobList.entries).toEqual([]);

    const crossed = await postJson(
      url,
      'bob',
      { decision: 'approve', actor: 'bob', reason: 'checked' },
      '/api/approvals/ask-1/decisions',
    );
    expect(crossed.status).toBe(404);
    expect(await crossed.json()).toEqual({ error: 'no approval has id "ask-1"' });

    expect((await postJson(url, 'bob', ask('thread-b'), '/api/approvals')).status).toBe(200);
    expect(
      (
        await postJson(
          url,
          'bob',
          { decision: 'approve', actor: 'bob', reason: 'checked' },
          '/api/approvals/ask-1/decisions',
        )
      ).status,
    ).toBe(200);
    const aliceList = (await (await get(url, 'alice', '/api/approvals')).json()) as {
      entries: { status: string }[];
    };
    expect(aliceList.entries).toEqual([expect.objectContaining({ status: 'pending' })]);

    expect(
      (
        await postJson(
          url,
          'alice',
          { decision: 'deny', actor: 'alice', reason: 'not checked' },
          '/api/approvals/ask-1/decisions',
        )
      ).status,
    ).toBe(200);
    expect(openQueueFile(queueFile).read().entries).toEqual([]);
  });
});
