/**
 * The browser side of the dual-store card sync: drive a card vault against the portal's
 * `POST /api/cards/sync` route without knowing how the transport carries JSON.
 *
 * ## Why the vault performs the merge again
 *
 * The server merges its replica with the one the browser sends and answers with both converged
 * replicas. This client reads the local replica from the vault, hands it to the transport, checks
 * that the answer names the vault's own replica on its client side and the server's own replica on
 * its server side, and merges the answered **server** replica back in through the vault's queued
 * `sync`. The server snapshot is the peer snapshot: its replica id is distinct from the vault's,
 * which the merge requires, and a local edit that lands while the exchange is in flight still
 * survives because the vault merges again under its lock instead of overwriting the row with a
 * snapshot read before the edit.
 *
 * ## Why the answer is checked by name
 *
 * The answer is remote input. A missing side, a side that is not a card replica, a client naming
 * another replica, or the same replica name on both sides are each refused by a named error
 * before anything is written to the vault.
 */

import { parseCardReplica } from './cards.js';
import type { CardReplica, MergeOutcome, SyncReport } from './cards.js';

/** The part of a card vault one sync needs: read the local replica, merge an answered one in. */
export type CardVaultSync = {
  read(): Promise<CardReplica>;
  sync(remote: unknown): Promise<MergeOutcome>;
};

/** One exchange with the server: the local snapshot out, the decoded JSON answer back. */
export type CardSyncTransport = (local: CardReplica) => Promise<unknown>;

/** The verified answer of one exchange: the server's replica and the converged view for this vault. */
export type CardSyncAnswer = {
  readonly server: CardReplica;
  readonly client: CardReplica;
};

/** One finished sync: the vault's converged replica, the vault's merge report and the server's side. */
export type CardSyncResult = {
  readonly replica: CardReplica;
  readonly report: SyncReport;
  readonly server: CardReplica;
};

/**
 * Verify a sync answer for a vault named `replica`: an object with a `server` and a `client` card
 * replica, the client naming this vault and the server naming a distinct replica.
 */
export function parseCardSyncAnswer(value: unknown, replica: string): CardSyncAnswer {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('a card sync answer must be an object');
  }
  const row = value as Record<string, unknown>;
  const server = row['server'];
  const client = row['client'];
  if (server === undefined || client === undefined) {
    throw new Error('a card sync answer needs both a "server" and a "client" replica');
  }
  let parsedServer: CardReplica;
  try {
    parsedServer = parseCardReplica(server);
  } catch (error: unknown) {
    throw new Error(`card sync answer "server" is not a card replica: ${(error as Error).message}`);
  }
  let parsedClient: CardReplica;
  try {
    parsedClient = parseCardReplica(client);
  } catch (error: unknown) {
    throw new Error(`card sync answer "client" is not a card replica: ${(error as Error).message}`);
  }
  if (parsedClient.replica !== replica) {
    throw new Error(`card sync answer names replica "${parsedClient.replica}", not "${replica}"`);
  }
  if (parsedServer.replica === parsedClient.replica) {
    throw new Error(`card sync answer names one replica "${replica}" on both sides`);
  }
  return { server: parsedServer, client: parsedClient };
}

/** Read the local replica, exchange it through the transport, and merge the server's snapshot in. */
export async function syncCardVault(
  vault: CardVaultSync,
  transport: CardSyncTransport,
): Promise<CardSyncResult> {
  const local = await vault.read();
  const answer = parseCardSyncAnswer(await transport(local), local.replica);
  const merged = await vault.sync(answer.server);
  return { replica: merged.local, report: merged.report, server: answer.server };
}

/** The part of a `fetch` response the transport reads: whether it succeeded, its status and body. */
export type CardSyncResponse = {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
};

/** One JSON POST to a URL; `fetch` satisfies it and a test can pass a fake. */
export type CardSyncFetch = (
  url: string,
  init: {
    readonly method: 'POST';
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
  },
) => Promise<CardSyncResponse>;

/** The error message a refused answer body names, or the raw body text when it names none. */
function answerError(text: string): string {
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
      const error = (body as Record<string, unknown>)['error'];
      if (typeof error === 'string') return error;
    }
  } catch {
    // Not JSON: the raw body text is the most specific description there is.
  }
  return text;
}

/** A transport that posts the local replica as JSON to the portal's sync route. */
export function cardSyncTransport(
  fetcher: CardSyncFetch,
  url = '/api/cards/sync',
): CardSyncTransport {
  return async (local) => {
    const response = await fetcher(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(local),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`card sync answered HTTP ${String(response.status)}: ${answerError(text)}`);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error('card sync answer is not valid JSON');
    }
  };
}
