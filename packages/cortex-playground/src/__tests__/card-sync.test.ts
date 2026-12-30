import { describe, expect, it } from 'vitest';

import {
  cardSyncTransport,
  emptyCardReplica,
  mergeCardReplicas,
  parseCardSyncAnswer,
  putCard,
  syncCardVault,
} from '../index.js';
import type { CardReplica, CardSyncFetch, CardSyncResponse } from '../index.js';

function replicaOf(name: string, id: string, text: string): CardReplica {
  const written = putCard(emptyCardReplica(name), { id, text, tags: [] }, '2026-12-27T01:00:00Z');
  if (!written.ok) throw new Error('fixture write failed');
  return written.replica;
}

describe('parseCardSyncAnswer', () => {
  const server = replicaOf('portal', 'server-note', 'from the server');
  const client = replicaOf('browser', 'browser-note', 'from the browser');

  it('accepts an answer with a server and a client replica of distinct replicas', () => {
    expect(parseCardSyncAnswer({ server, client, report: {} }, 'browser')).toEqual({
      server,
      client,
    });
  });

  it('refuses a non-object answer and an answer missing a side', () => {
    expect(() => parseCardSyncAnswer(null, 'browser')).toThrow(
      'a card sync answer must be an object',
    );
    expect(() => parseCardSyncAnswer('answer', 'browser')).toThrow(
      'a card sync answer must be an object',
    );
    expect(() => parseCardSyncAnswer([], 'browser')).toThrow(
      'a card sync answer must be an object',
    );
    expect(() => parseCardSyncAnswer({ server }, 'browser')).toThrow(
      'a card sync answer needs both a "server" and a "client" replica',
    );
    expect(() => parseCardSyncAnswer({ client }, 'browser')).toThrow(
      'a card sync answer needs both a "server" and a "client" replica',
    );
  });

  it('refuses a side that is not a card replica', () => {
    expect(() => parseCardSyncAnswer({ server: { version: 2 }, client }, 'browser')).toThrow(
      'card sync answer "server" is not a card replica: a card replica must have version 1',
    );
    expect(() =>
      parseCardSyncAnswer({ server, client: { version: 1, replica: 'browser' } }, 'browser'),
    ).toThrow(
      'card sync answer "client" is not a card replica: card replica cards must be an array',
    );
  });

  it('refuses a client naming another replica and one replica on both sides', () => {
    expect(() => parseCardSyncAnswer({ server, client }, 'phone')).toThrow(
      'card sync answer names replica "browser", not "phone"',
    );
    expect(() => parseCardSyncAnswer({ server: client, client }, 'browser')).toThrow(
      'card sync answer names one replica "browser" on both sides',
    );
  });
});

describe('syncCardVault', () => {
  it('reads the local replica, sends it out and merges the answered server replica in', async () => {
    const local = replicaOf('browser', 'browser-note', 'from the browser');
    const remote = replicaOf('portal', 'server-note', 'from the server');
    const merged = mergeCardReplicas(remote, local);
    const sent: CardReplica[] = [];
    const mergedIn: unknown[] = [];
    const vault = {
      read: () => Promise.resolve(local),
      sync: (incoming: unknown) => {
        mergedIn.push(incoming);
        return Promise.resolve(merged);
      },
    };
    const result = await syncCardVault(vault, (snapshot) => {
      sent.push(snapshot);
      return Promise.resolve({ server: merged.local, client: merged.remote, report: {} });
    });
    expect(sent).toEqual([local]);
    expect(mergedIn).toEqual([merged.local]);
    expect(result).toEqual({
      replica: merged.local,
      report: merged.report,
      server: merged.local,
    });
    expect(result.replica.cards.map((card) => card.id)).toEqual(['browser-note', 'server-note']);
  });

  it('names a malformed answer and a failed transport without touching the vault', async () => {
    const local = replicaOf('browser', 'browser-note', 'from the browser');
    const touched: unknown[] = [];
    const vault = {
      read: () => Promise.resolve(local),
      sync: (incoming: unknown) => {
        touched.push(incoming);
        return Promise.reject(new Error('should not merge'));
      },
    };
    await expect(syncCardVault(vault, () => Promise.resolve('nope'))).rejects.toThrow(
      'a card sync answer must be an object',
    );
    await expect(
      syncCardVault(vault, () => Promise.reject(new Error('network down'))),
    ).rejects.toThrow('network down');
    expect(touched).toEqual([]);
  });
});

function answerOf(text: string, ok = true, status = ok ? 200 : 400): CardSyncResponse {
  return { ok, status, text: () => Promise.resolve(text) };
}

describe('cardSyncTransport', () => {
  const local = replicaOf('browser', 'browser-note', 'from the browser');

  it('posts the local replica as JSON to the sync route and returns the decoded answer', async () => {
    const calls: { url: string; init: unknown }[] = [];
    const fetcher: CardSyncFetch = (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(answerOf('{"server":{},"client":{}}'));
    };
    const transport = cardSyncTransport(fetcher);
    await expect(transport(local)).resolves.toEqual({ server: {}, client: {} });
    expect(calls).toEqual([
      {
        url: '/api/cards/sync',
        init: {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(local),
        },
      },
    ]);
    const custom = cardSyncTransport(
      () => Promise.resolve(answerOf('{"ok":true}')),
      'https://portal.example/api/cards/sync',
    );
    await expect(custom(local)).resolves.toEqual({ ok: true });
  });

  it('names a refused answer by its HTTP status and error message', async () => {
    const refused = cardSyncTransport(() =>
      Promise.resolve(
        answerOf('{"error":"sync refused: replica \\"portal\\" is this server"}', false),
      ),
    );
    await expect(refused(local)).rejects.toThrow(
      'card sync answered HTTP 400: sync refused: replica "portal" is this server',
    );
    const unstructured = cardSyncTransport(() =>
      Promise.resolve(answerOf('upstream unavailable', false, 503)),
    );
    await expect(unstructured(local)).rejects.toThrow(
      'card sync answered HTTP 503: upstream unavailable',
    );
    const nameless = cardSyncTransport(() =>
      Promise.resolve(answerOf('{"message":"no error field"}', false, 500)),
    );
    await expect(nameless(local)).rejects.toThrow(
      'card sync answered HTTP 500: {"message":"no error field"}',
    );
    const listed = cardSyncTransport(() =>
      Promise.resolve(answerOf('["not","an","object"]', false, 500)),
    );
    await expect(listed(local)).rejects.toThrow(
      'card sync answered HTTP 500: ["not","an","object"]',
    );
  });

  it('refuses a successful answer whose body is not JSON', async () => {
    const transport = cardSyncTransport(() => Promise.resolve(answerOf('<html>oops</html>')));
    await expect(transport(local)).rejects.toThrow('card sync answer is not valid JSON');
  });
});
