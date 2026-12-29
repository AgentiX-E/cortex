import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  emptyCardReplica,
  foldRun,
  interruptsOf,
  putCard,
  serialiseCardReplica,
  type AguiEvent,
  type CapabilityTile,
  type QaAnswer,
  type OntologyReasoning,
  type CardReplica,
} from '../index.js';
import {
  MAX_BODY_BYTES,
  openCardFile,
  openQueueFile,
  resumeRefusalStatus,
  startPlaygroundServer,
} from '../node/index.js';
import type { CardStore, QueueStore, RunningPlayground } from '../node/index.js';

const KEY = 'portal-test-key';
const HASH = '0'.repeat(64);

function tile(): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'write value gate',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: false, d4: true },
    site: 'packages/cortex-core/src/value/value.ts',
  };
}

const roots: string[] = [];
const running: RunningPlayground[] = [];

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'cortex-portal-'));
  roots.push(root);
  return root;
}

async function serve(
  options: {
    store?: QueueStore;
    cards?: CardStore;
    now?: () => string;
    port?: number;
    host?: string;
  } = {},
): Promise<{ server: RunningPlayground; store: QueueStore; cards?: CardStore }> {
  const store = options.store ?? openQueueFile(join(scratch(), 'queue.json'));
  const cards = options.cards;
  const server = await startPlaygroundServer({
    tiles: [tile()],
    approvalKey: KEY,
    store,
    ...(cards === undefined ? {} : { cards }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.port === undefined ? {} : { port: options.port }),
    ...(options.host === undefined ? {} : { host: options.host }),
  });
  running.push(server);
  return { server, store, ...(cards === undefined ? {} : { cards }) };
}

afterEach(async () => {
  while (running.length > 0) await (running.pop() as RunningPlayground).close();
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

function ask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    interruptId: 'ask-1',
    threadId: 'thread-1',
    runId: 'run-1',
    changeSetHash: HASH,
    reason: 'merge the change set',
    openedAt: '2026-12-26T00:00:00Z',
    ...overrides,
  };
}

function decision(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    decision: 'approve',
    actor: 'reviewer',
    reason: 'checked the diff',
    ...overrides,
  };
}

function postJson(body: unknown, path = '/api/approvals'): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

let baseUrl = '';

function sseEvents(text: string): AguiEvent[] {
  expect(text.endsWith('\n\n')).toBe(true);
  for (const line of text.split('\n').filter((one) => one !== '')) {
    expect(line.startsWith('data: ')).toBe(true);
  }
  return text
    .split('\n\n')
    .filter((frame) => frame !== '')
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as AguiEvent);
}

describe('playground HTTP server', () => {
  it('serves the capability map page and the tiles JSON', async () => {
    const { server } = await serve();
    baseUrl = server.url;
    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);

    const page = await fetch(`${baseUrl}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await page.text();
    expect(html).toContain('Cortex capability map');
    expect(html).toContain('cap-1 write value gate');
    expect(html).toContain("default-src 'none'");

    const map = await fetch(`${baseUrl}/api/capabilities`);
    expect(map.status).toBe(200);
    expect(map.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await map.json()).toEqual({ tiles: [tile()] });
  });

  it('serves the built-in input format capability table', async () => {
    const { server } = await serve();
    const response = await fetch(`${server.url}/api/formats`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    const payload = (await response.json()) as {
      formats: {
        formatId: string;
        version: string;
        capabilities: string[];
        hasDetector: boolean;
      }[];
    };
    expect(payload.formats).toHaveLength(39);
    const rdfa = payload.formats.find((row) => row.formatId === 'rdfa');
    expect(rdfa).toEqual({
      formatId: 'rdfa',
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    for (const formatId of ['owl-functional', 'owl-xml']) {
      expect(payload.formats.find((row) => row.formatId === formatId)).toEqual({
        formatId,
        version: '1',
        capabilities: ['span-addressable', 'streaming'],
        hasDetector: true,
        hasConnector: false,
        hasBinding: false,
      });
    }
    for (const formatId of ['shacl', 'skos', 'obo-graphs', 'okf', 'r2rml']) {
      expect(payload.formats.find((row) => row.formatId === formatId)).toEqual({
        formatId,
        version: '1',
        capabilities: ['span-addressable', 'streaming'],
        hasDetector: true,
        hasConnector: false,
        hasBinding: false,
      });
    }
    expect(payload.formats.find((row) => row.formatId === 'codegraph')).toEqual({
      formatId: 'codegraph',
      version: '1',
      capabilities: ['span-addressable', 'qualified-names'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(payload.formats.find((row) => row.formatId === 'agent-trace')).toEqual({
      formatId: 'agent-trace',
      version: '1',
      capabilities: ['span-addressable', 'stable-row-id'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(payload.formats.every((row) => row.hasDetector)).toBe(true);
  });

  it('reads an uploaded file through the built-in decoders', async () => {
    const { server } = await serve();
    baseUrl = server.url;
    const response = await fetch(
      `${baseUrl}/api/upload?name=${encodeURIComponent('my notes.md')}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: '# Heading\n\nSome body.\n',
      },
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      reading: {
        ok: boolean;
        fileName: string;
        formatId: string;
        chunks: number;
        refusals: unknown[];
      };
    };
    expect(payload.reading.ok).toBe(true);
    expect(payload.reading.fileName).toBe('my notes.md');
    expect(payload.reading.formatId).toBe('markdown');
    expect(payload.reading.chunks).toBeGreaterThan(0);
    expect(payload.reading.refusals).toEqual([]);
  });

  it('refuses an upload with a missing or blank name', async () => {
    const { server } = await serve();
    baseUrl = server.url;
    for (const query of ['', '?name=', '?name=%20']) {
      const response = await fetch(`${baseUrl}/api/upload${query}`, { method: 'POST', body: 'x' });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: 'upload needs a non-blank name query parameter',
      });
    }
  });

  it('pauses an approval as AG-UI run events over SSE and persists the ask', async () => {
    const { server, store } = await serve({ now: () => '2026-12-26T12:00:00Z' });
    baseUrl = server.url;
    const response = await postJson(ask({ expiresAt: '2026-12-27T00:00:00Z' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    const events = sseEvents(await response.text());
    expect(events.map((event) => event.type)).toEqual([
      'RUN_STARTED',
      'STATE_SNAPSHOT',
      'RUN_FINISHED',
    ]);
    const folded = foldRun(events);
    expect(folded.ok).toBe(true);
    if (!folded.ok) return;
    expect(folded.threadId).toBe('thread-1');
    expect(folded.runId).toBe('run-1');
    const interrupts = interruptsOf(folded);
    expect(interrupts.map((one) => one.id)).toEqual(['ask-1']);
    expect(interrupts[0]!.expiresAt).toBe('2026-12-27T00:00:00Z');

    expect(store.read().entries).toEqual([
      expect.objectContaining({
        interruptId: 'ask-1',
        status: 'pending',
        expiresAt: '2026-12-27T00:00:00Z',
      }),
    ]);
    const listed = await fetch(`${baseUrl}/api/approvals`);
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as { entries: { interruptId: string; status: string }[] };
    expect(body.entries).toEqual([
      expect.objectContaining({ interruptId: 'ask-1', status: 'pending' }),
    ]);
  });

  it('refuses malformed JSON and an invalid ask before any stream opens', async () => {
    const { server } = await serve();
    baseUrl = server.url;
    const malformed = await fetch(`${baseUrl}/api/approvals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{nope',
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ error: 'request body is not valid JSON' });

    const invalid = await postJson(ask({ changeSetHash: 'zz' }));
    expect(invalid.status).toBe(400);
    const payload = (await invalid.json()) as { error: string };
    expect(payload.error).toContain('approval ask refused: bad-field:');

    const duplicate = await postJson(ask());
    expect(duplicate.status).toBe(200);
    await duplicate.text();
    const again = await postJson(ask());
    expect(again.status).toBe(400);
    expect(((await again.json()) as { error: string }).error).toContain('duplicate-interrupt');
  });

  it('records an approval decision, replays it idempotently and folds the resumed run', async () => {
    const { server, store } = await serve({ now: () => '2026-12-26T12:00:00Z' });
    baseUrl = server.url;
    const paused = await postJson(ask({ expiresAt: '2026-12-27T00:00:00Z' }));
    expect(paused.status).toBe(200);
    await paused.text();

    const first = await postJson(decision(), '/api/approvals/ask-1/decisions');
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    const events = sseEvents(await first.text());
    expect(events.map((event) => event.type)).toEqual([
      'RUN_STARTED',
      'STEP_STARTED',
      'STEP_FINISHED',
      'STATE_SNAPSHOT',
      'RUN_FINISHED',
    ]);
    const folded = foldRun(events);
    expect(folded.ok).toBe(true);
    if (!folded.ok) return;
    expect(folded.runId).toBe('run-1-resume');
    expect(folded.state).toEqual({
      changeSetHash: HASH,
      approvalId: 'ask-1',
      decision: 'approve',
      replay: false,
      applied: 1,
    });
    expect(folded.end).toEqual({ kind: 'finished', outcome: { type: 'success' } });
    expect(store.read().entries[0]).toMatchObject({
      status: 'resolved',
      decision: 'approve',
      resolvedAt: expect.any(String),
    });
    expect(store.read().state.applied).toHaveLength(1);

    const retried = await postJson(decision(), '/api/approvals/ask-1/decisions');
    expect(retried.status).toBe(200);
    const replayed = sseEvents(await retried.text());
    const again = foldRun(replayed);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.state).toMatchObject({ decision: 'approve', replay: true, applied: 1 });
    expect(store.read().state.applied).toHaveLength(1);

    const opposite = await postJson(
      decision({ decision: 'deny' }),
      '/api/approvals/ask-1/decisions',
    );
    expect(opposite.status).toBe(409);
    expect(((await opposite.json()) as { error: string }).error).toContain('decision-conflict');
  });

  it('records a deny decision without an expiresAt and keeps the entry resolved', async () => {
    const { server, store } = await serve();
    baseUrl = server.url;
    const paused = await postJson(ask({ interruptId: 'ask-2' }));
    expect(paused.status).toBe(200);
    await paused.text();
    const denied = await postJson(decision({ decision: 'deny' }), '/api/approvals/ask-2/decisions');
    expect(denied.status).toBe(200);
    const events = sseEvents(await denied.text());
    expect(events[3]).toMatchObject({ type: 'STATE_SNAPSHOT', snapshot: { decision: 'deny' } });
    expect(store.read().entries[0]).toMatchObject({ status: 'resolved', decision: 'deny' });
  });

  it('refuses a decision on an expired ask with 410', async () => {
    let clock = '2026-12-26T00:00:00Z';
    const { server } = await serve({ now: () => clock });
    baseUrl = server.url;
    const paused = await postJson(ask({ expiresAt: '2026-12-26T06:00:00Z' }));
    expect(paused.status).toBe(200);
    await paused.text();
    clock = '2026-12-26T06:00:00Z';
    const late = await postJson(decision(), '/api/approvals/ask-1/decisions');
    expect(late.status).toBe(410);
    expect(((await late.json()) as { error: string }).error).toContain('resume refused: expired:');
  });

  it('maps a resume refusal to its HTTP status: expired is 410 and any other kind is 400', () => {
    expect(resumeRefusalStatus('expired')).toBe(410);
    expect(resumeRefusalStatus('bad-payload')).toBe(400);
  });

  it('validates the decision body and the approval id before looking anything up', async () => {
    const { server } = await serve();
    baseUrl = server.url;
    const missing = await postJson(decision(), '/api/approvals/nope/decisions');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'no approval has id "nope"' });

    const badEncoding = await fetch(`${baseUrl}/api/approvals/%E0%A4%A/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(decision()),
    });
    expect(badEncoding.status).toBe(400);
    expect(await badEncoding.json()).toEqual({
      error: 'approval id is not valid percent-encoding',
    });

    const notObject = await fetch(`${baseUrl}/api/approvals/ask-1/decisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '[1]',
    });
    expect(notObject.status).toBe(400);
    expect(await notObject.json()).toEqual({ error: 'a decision must be a JSON object' });

    const maybe = await postJson(decision({ decision: 'maybe' }), '/api/approvals/ask-1/decisions');
    expect(maybe.status).toBe(400);
    expect(await maybe.json()).toEqual({ error: 'decision must be approve or deny' });

    const noActor = await postJson(decision({ actor: ' ' }), '/api/approvals/ask-1/decisions');
    expect(noActor.status).toBe(400);
    expect(await noActor.json()).toEqual({ error: 'actor must be a non-blank string' });

    const numericActor = await postJson(decision({ actor: 42 }), '/api/approvals/ask-1/decisions');
    expect(numericActor.status).toBe(400);
    expect(await numericActor.json()).toEqual({ error: 'actor must be a non-blank string' });

    const noReason = await postJson(decision({ reason: '' }), '/api/approvals/ask-1/decisions');
    expect(noReason.status).toBe(400);
    expect(await noReason.json()).toEqual({ error: 'reason must be a non-blank string' });

    const numericReason = await postJson(
      decision({ reason: 42 }),
      '/api/approvals/ask-1/decisions',
    );
    expect(numericReason.status).toBe(400);
    expect(await numericReason.json()).toEqual({ error: 'reason must be a non-blank string' });
  });

  it('answers an unknown route with 404 and an oversized body with 413', async () => {
    const { server } = await serve();
    baseUrl = server.url;
    for (const init of [{ method: 'GET' }, { method: 'POST', body: '{}' }]) {
      const response = await fetch(`${baseUrl}/api/nope`, init);
      expect(response.status).toBe(404);
      expect(((await response.json()) as { error: string }).error).toContain('no route for');
    }
    const big = await fetch(`${baseUrl}/api/upload?name=big.txt`, {
      method: 'POST',
      body: 'x'.repeat(MAX_BODY_BYTES + 1),
    });
    expect(big.status).toBe(413);
    expect(((await big.json()) as { error: string }).error).toContain('exceeds 1048576 bytes');
  });

  it('answers 500 when the queue store cannot be read', async () => {
    const file = join(scratch(), 'broken.json');
    const { server } = await serve();
    baseUrl = server.url;
    writeFileSync(file, 'not json', 'utf8');
    const store = openQueueFile(file);
    const second = await serve({ store, port: 0, host: '127.0.0.1' });
    const response = await fetch(`${second.server.url}/api/approvals`);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'approval queue is not valid JSON' });
  });

  it('rejects a second server bound to a port already in use and closes cleanly', async () => {
    const { server } = await serve();
    baseUrl = server.url;
    const clash = await startPlaygroundServer({
      tiles: [tile()],
      approvalKey: KEY,
      store: openQueueFile(join(scratch(), 'other.json')),
      port: server.port,
      host: '127.0.0.1',
    }).then(
      (started) => {
        running.push(started);
        return 'listened';
      },
      (error: Error) => (error as NodeJS.ErrnoException).code,
    );
    expect(clash).toBe('EADDRINUSE');
    await server.close();
  });
});

describe('memory card routes', () => {
  function clientReplica(): CardReplica {
    let replica = emptyCardReplica('browser');
    const first = putCard(
      replica,
      { id: 'browser-note', text: 'from the browser', tags: ['local'] },
      '2026-12-26T00:00:00Z',
    );
    if (!first.ok) throw new Error('fixture write failed');
    replica = first.replica;
    const second = putCard(
      replica,
      { id: 'shared', text: 'both sides', tags: [] },
      '2026-12-26T00:00:00Z',
    );
    if (!second.ok) throw new Error('fixture write failed');
    return second.replica;
  }

  it('keeps the card routes absent when no card store is wired', async () => {
    const { server } = await serve();
    baseUrl = server.url;
    expect((await fetch(`${baseUrl}/api/cards`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/cards`)).status).toBe(404);
    expect((await postJson({ id: 'x', text: 'y', tags: [] }, '/api/cards')).status).toBe(404);
  });

  it('creates, lists, renders and forgets memory cards over HTTP', async () => {
    const cards = openCardFile(join(scratch(), 'cards.json'));
    const { server } = await serve({ cards, now: () => '2026-12-26T03:00:00Z' });
    baseUrl = server.url;

    const empty = (await (await fetch(`${baseUrl}/api/cards`)).json()) as { replica: CardReplica };
    expect(empty.replica).toEqual({ version: 1, replica: 'portal', cards: [] });
    expect(await (await fetch(`${baseUrl}/cards`)).text()).toContain('No memory cards yet.');

    const created = await postJson(
      { id: 'note-1', text: 'a < b & "quoted"', tags: ['work'] },
      '/api/cards',
    );
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as { replica: CardReplica; card: { id: string } };
    expect(createdBody.card.id).toBe('note-1');
    expect(createdBody.replica.cards).toHaveLength(1);
    expect(createdBody.replica.cards[0]).toMatchObject({
      text: 'a < b & "quoted"',
      tags: ['work'],
      createdAt: '2026-12-26T03:00:00Z',
      stamp: { counter: 1, replica: 'portal' },
      deleted: false,
    });

    expect((await fetch(`${baseUrl}/api/approvals`)).status).toBe(200);

    const page = await (await fetch(`${baseUrl}/cards`)).text();
    expect(page).toContain('a &lt; b &amp; &quot;quoted&quot;');
    expect(page).toContain('#work');
    expect(page).not.toContain('<script');

    const refused = await postJson({ id: 'note-2', text: ' ', tags: [] }, '/api/cards');
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain(
      'card refused: bad-field: text must be a non-blank string',
    );

    const unknown = await postJson({ id: 'missing' }, '/api/cards/forget');
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as { error: string }).error).toContain(
      'forget refused: unknown-card: no card has id "missing"',
    );
    const malformed = await postJson('not an object', '/api/cards/forget');
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { error: string }).error).toContain('forget refused:');

    const forgotten = await postJson({ id: 'note-1' }, '/api/cards/forget');
    expect(forgotten.status).toBe(200);
    const forgottenBody = (await forgotten.json()) as {
      card: { deleted: boolean; text: string };
      replay: boolean;
    };
    expect(forgottenBody.card).toMatchObject({ deleted: true, text: '' });
    expect(forgottenBody.replay).toBe(false);
    const replayed = await postJson({ id: 'note-1' }, '/api/cards/forget');
    expect(((await replayed.json()) as { replay: boolean }).replay).toBe(true);
    expect(cards.read().cards[0]).toMatchObject({ deleted: true, text: '' });
  });

  it('syncs a browser replica into the server replica, reports the merge and persists it', async () => {
    const file = join(scratch(), 'cards.json');
    const cards = openCardFile(file);
    const { server } = await serve({ cards, now: () => '2026-12-26T04:00:00Z' });
    baseUrl = server.url;
    await postJson({ id: 'server-note', text: 'from the server', tags: [] }, '/api/cards');

    const client = clientReplica();
    const first = await postJson(parseJson(serialiseCardReplica(client)), '/api/cards/sync');
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      server: CardReplica;
      client: CardReplica;
      report: { appliedToLocal: string[]; appliedToRemote: string[]; inSync: string[] };
    };
    expect(firstBody.server.cards.map((card) => card.id)).toEqual([
      'browser-note',
      'server-note',
      'shared',
    ]);
    expect(firstBody.client.replica).toBe('browser');
    expect(firstBody.server.cards).toEqual(firstBody.client.cards);
    expect(firstBody.report.appliedToRemote).toEqual(['server-note']);
    expect(firstBody.report.appliedToLocal).toEqual(['browser-note', 'shared']);

    // Both sides now edit "shared" offline: server through the API, browser locally.
    await postJson({ id: 'shared', text: 'server edit', tags: [] }, '/api/cards');
    const second = putCard(
      firstBody.client,
      { id: 'shared', text: 'browser edit', tags: [] },
      '2026-12-26T05:00:00Z',
    );
    if (!second.ok) throw new Error('fixture edit failed');
    const conflicted = await postJson(
      parseJson(serialiseCardReplica(second.replica)),
      '/api/cards/sync',
    );
    expect(conflicted.status).toBe(200);
    const conflictedBody = (await conflicted.json()) as {
      server: CardReplica;
      client: CardReplica;
      report: {
        conflicts: {
          id: string;
          resolution: string;
          winner: { counter: number; replica: string };
        }[];
      };
    };
    expect(conflictedBody.report.conflicts).toHaveLength(1);
    expect(conflictedBody.report.conflicts[0]).toMatchObject({
      id: 'shared',
      resolution: 'newer-stamp',
      winner: { counter: 3, replica: 'portal' },
    });
    expect(conflictedBody.server.cards).toEqual(conflictedBody.client.cards);
    expect(conflictedBody.server.cards.find((card) => card.id === 'shared')?.text).toBe(
      'server edit',
    );

    // Restart over the same card file: the merged replica is what a fresh process reads.
    const restarted = await serve({ cards: openCardFile(file) });
    baseUrl = restarted.server.url;
    const reread = (await (await fetch(`${baseUrl}/api/cards`)).json()) as { replica: CardReplica };
    expect(reread.replica.cards).toEqual(conflictedBody.server.cards);
  });

  it('refuses a malformed sync body and a replica that reuses the server name', async () => {
    const cards = openCardFile(join(scratch(), 'cards.json'));
    const { server } = await serve({ cards });
    baseUrl = server.url;
    const badVersion = await postJson(
      { version: 2, replica: 'browser', cards: [] },
      '/api/cards/sync',
    );
    expect(badVersion.status).toBe(400);
    expect(((await badVersion.json()) as { error: string }).error).toBe(
      'sync refused: a card replica must have version 1',
    );
    const ownName = await postJson(
      parseJson(serialiseCardReplica(emptyCardReplica('portal'))),
      '/api/cards/sync',
    );
    expect(ownName.status).toBe(400);
    expect(((await ownName.json()) as { error: string }).error).toBe(
      `sync refused: replica "portal" is this server's own replica id`,
    );
  });
});

function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}

describe('knowledge question route', () => {
  function askQa(base: string, body: unknown): Promise<Response> {
    return fetch(`${base}/api/qa`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it('answers a question over the posted passages', async () => {
    const { server } = await serve();
    const response = await askQa(server.url, {
      question: 'cache eviction',
      passages: [
        { id: 'note-1', text: 'Cache eviction removes the oldest note. It runs nightly.' },
        { id: 'note-2', text: 'Deployment steps for the service.' },
      ],
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { answer: QaAnswer };
    expect(body.answer.outcome).toBe('answered');
    expect(body.answer.citations).toEqual(['note-1']);
    expect(body.answer.answer).toBe('Cache eviction removes the oldest note.');
    expect(body.answer.hits).toEqual([{ id: 'note-1', score: 2, matched: ['cache', 'eviction'] }]);
  });

  it('accepts a question with no matching passage as an outcome', async () => {
    const { server } = await serve();
    const response = await askQa(server.url, {
      question: 'unrelated words',
      passages: [{ id: 'p', text: 'nothing here' }],
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { answer: QaAnswer };
    expect(body.answer).toMatchObject({ outcome: 'no-match', answer: null, citations: [] });
  });

  it('refuses a malformed question body by name', async () => {
    const { server } = await serve();
    for (const [body, text] of [
      [['not', 'a', 'record'], 'a question must be a JSON object'],
      [{ question: 7, passages: [] }, 'question must be a string'],
      [{ question: 'q', passages: 'none' }, 'passages must be an array'],
      [
        { question: 'q', passages: [{ id: 'p' }] },
        'each passage needs a non-blank id and a string text',
      ],
      [
        { question: 'q', passages: [{ id: ' ', text: 't' }] },
        'each passage needs a non-blank id and a string text',
      ],
      [
        { question: 'q', passages: [{ id: 1, text: 't' }] },
        'each passage needs a non-blank id and a string text',
      ],
      [
        { question: 'q', passages: [{ id: 'p', text: 2 }] },
        'each passage needs a non-blank id and a string text',
      ],
      [{ question: 'q', passages: ['raw'] }, 'each passage needs a non-blank id and a string text'],
    ] as [unknown, string][]) {
      const response = await askQa(server.url, body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: text });
    }
  });
});

describe('ontology reasoning route', () => {
  function reason(base: string, body: unknown): Promise<Response> {
    return fetch(`${base}/api/reasoning`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  const DOCUMENT = {
    id: 'shop',
    classes: [{ id: 'Customer', subClassOf: ['Agent'] }, { id: 'Agent' }],
    properties: [{ id: 'name', kind: 'datatype', domain: 'Agent', range: 'xsd:string' }],
  };

  it('reasons over the posted document and answers the reading', async () => {
    const { server } = await serve();
    const response = await reason(server.url, { document: DOCUMENT });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { reasoning: OntologyReasoning };
    expect(body.reasoning.id).toBe('shop');
    expect(body.reasoning.classes).toEqual([
      { id: 'Agent', ancestors: [], inherited: ['name'] },
      { id: 'Customer', ancestors: ['Agent'], inherited: ['name'] },
    ]);
    expect(body.reasoning.links).toBe(1);
    expect(body.reasoning.cyclic).toEqual([]);
  });

  it('refuses a malformed reasoning request by name', async () => {
    const { server } = await serve();
    for (const [body, text] of [
      [['not', 'an', 'object'], 'a reasoning request must be a JSON object'],
      [{}, 'reasonOntology needs an ontology document object'],
      [{ document: 'none' }, 'reasonOntology needs an ontology document object'],
      [
        { document: { id: 'x', classes: 'none', properties: [] } },
        'reasonOntology needs classes as an array',
      ],
      [
        { document: { id: 'x', classes: [{ id: 'A' }, { id: 'A' }], properties: [] } },
        'reasonOntology received duplicate class id "A"',
      ],
    ] as [unknown, string][]) {
      const response = await reason(server.url, body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: text });
    }
  });
});

describe('capability export route', () => {
  it('exports the capability map as Turtle negotiated from Accept by default', async () => {
    const { server } = await serve();
    const response = await fetch(`${server.url}/api/export`, {
      headers: { accept: 'text/turtle' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/turtle');
    expect(response.headers.get('content-disposition')).toBe('inline; filename="output.ttl"');
    expect(response.headers.get('x-cortex-export-format')).toBe('turtle');
    expect(response.headers.get('x-cortex-export-variant')).toBe('compact');
    const text = await response.text();
    expect(text).toContain('@prefix cx: <https://cortex.local/vocab#> .');
    expect(text).toContain('a cx:Capability');
    expect(text).toContain('"write value gate"');
    expect(text).toContain('cx:state "product"');
    expect(text).toContain('cx:gated false');
    expect(text).toContain('cx:d1 true');
    expect(text).toContain('cx:d3 false');
    expect(text).toContain('cx:site "packages/cortex-core/src/value/value.ts"');
  });

  it('honours an explicit format and variant and negotiates by q value', async () => {
    const { server } = await serve();
    const full = await fetch(`${server.url}/api/export?format=turtle&variant=full`);
    expect(full.status).toBe(200);
    expect(full.headers.get('x-cortex-export-variant')).toBe('full');
    const fullText = await full.text();
    expect(fullText).not.toContain('@prefix');
    expect(fullText).toContain('<https://cortex.local/capability/cap-1>');
    expect(fullText).toContain('<https://cortex.local/vocab#Capability>');

    const negotiated = await fetch(`${server.url}/api/export`, {
      headers: { accept: 'application/rdf+xml;q=0.9, text/turtle;q=0.1' },
    });
    expect(negotiated.status).toBe(200);
    expect(negotiated.headers.get('x-cortex-export-format')).toBe('rdfxml');
    expect(negotiated.headers.get('content-type')).toBe('application/rdf+xml');
    expect(await negotiated.text()).toContain('<rdf:RDF');

    const ntriples = await fetch(`${server.url}/api/export?format=ntriples`);
    expect(ntriples.status).toBe(200);
    expect(ntriples.headers.get('content-type')).toBe('application/n-triples');
    expect(await ntriples.text()).toContain('"write value gate" .');
  });

  it('refuses an unknown format, a non-graph format, an unknown variant and an unmatched Accept', async () => {
    const { server } = await serve();
    const unknown = await fetch(`${server.url}/api/export?format=unknown`);
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({
      error: 'format "unknown" is not exported by cortex-io',
    });

    const nonGraph = await fetch(`${server.url}/api/export?format=sparql-json`);
    expect(nonGraph.status).toBe(400);
    expect(await nonGraph.json()).toEqual({
      error:
        'format "sparql-json" needs the "select/ask" input kind, the capability map produces a graph',
    });

    const variant = await fetch(`${server.url}/api/export?format=turtle&variant=fancy`);
    expect(variant.status).toBe(400);
    expect(await variant.json()).toEqual({
      error: 'format "turtle" has no variant "fancy" (known: compact, full)',
    });

    const accept = await fetch(`${server.url}/api/export`, { headers: { accept: 'image/png' } });
    expect(accept.status).toBe(406);
    expect(await accept.json()).toEqual({ error: 'no export format matches the Accept header' });
  });

  it('treats a missing Accept header as any media type and picks the first graph format', async () => {
    const { server } = await serve();
    const response = await new Promise<{ status: number; body: string; type: string }>(
      (resolve, reject) => {
        import('node:http').then(({ request }) => {
          const req = request(`${server.url}/api/export`, { method: 'GET' }, (res) => {
            let body = '';
            res.on('data', (chunk) => (body += chunk));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                body,
                type: String(res.headers['content-type']),
              }),
            );
          });
          req.on('error', reject);
          req.end();
        });
      },
    );
    expect(response.status).toBe(200);
    expect(response.type).toBe('text/turtle');
    expect(response.body).toContain('a cx:Capability');
  });
});

describe('upload convert route', () => {
  it('converts a CSV upload into CSV and a Turtle upload into the negotiated RDF syntax', async () => {
    const { server } = await serve();
    const csv = await fetch(`${server.url}/api/convert?name=people.csv&format=csv`, {
      method: 'POST',
      body: 'name,age\nAlice,30\nBob,25\n',
    });
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toBe('text/csv');
    expect(csv.headers.get('content-disposition')).toBe('inline; filename="converted.csv"');
    expect(csv.headers.get('x-cortex-export-format')).toBe('csv');
    expect(csv.headers.get('x-cortex-export-variant')).toBe('standard');
    expect(csv.headers.get('x-cortex-export-source')).toBe('csv');
    const csvText = await csv.text();
    expect(csvText).toContain('name,age');
    expect(csvText).toContain('Alice,30');

    const turtle = '@prefix ex: <http://x/> .\nex:s ex:p "o" .\n';
    const rdfxml = await fetch(`${server.url}/api/convert?name=data.ttl`, {
      method: 'POST',
      headers: { accept: 'text/turtle;q=0.1, application/rdf+xml;q=0.9' },
      body: turtle,
    });
    expect(rdfxml.status).toBe(200);
    expect(rdfxml.headers.get('x-cortex-export-format')).toBe('rdfxml');
    expect(rdfxml.headers.get('x-cortex-export-source')).toBe('turtle');
    expect(await rdfxml.text()).toContain('<rdf:RDF');

    const full = await fetch(`${server.url}/api/convert?name=data.ttl&format=turtle&variant=full`, {
      method: 'POST',
      body: turtle,
    });
    expect(full.status).toBe(200);
    expect(full.headers.get('x-cortex-export-variant')).toBe('full');
    const fullText = await full.text();
    expect(fullText).not.toContain('@prefix');
    expect(fullText).toContain('<http://x/s>');
  });

  it('treats a missing Accept header on a convert as any media type', async () => {
    const { server } = await serve();
    const response = await new Promise<{
      status: number;
      body: string;
      type: string;
      format: string;
    }>((resolve, reject) => {
      import('node:http').then(({ request }) => {
        const req = request(
          `${server.url}/api/convert?name=data.ttl`,
          { method: 'POST' },
          (res) => {
            let body = '';
            res.on('data', (chunk) => (body += chunk));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                body,
                type: String(res.headers['content-type']),
                format: String(res.headers['x-cortex-export-format']),
              }),
            );
          },
        );
        req.on('error', reject);
        req.end('@prefix ex: <http://x/> .\nex:s ex:p "o" .\n');
      });
    });
    expect(response.status).toBe(200);
    expect(response.type).toBe('text/turtle');
    expect(response.format).toBe('turtle');
    expect(response.body).toContain('<http://x/s> <http://x/p> "o" .');
  });

  it('keeps named graphs from a TriG upload when exporting to TriG', async () => {
    const { server } = await serve();
    const trig = await fetch(`${server.url}/api/convert?name=data.trig&format=trig`, {
      method: 'POST',
      body: '<http://x/g> { <http://x/s> <http://x/p> "o" }\n',
    });
    expect(trig.status).toBe(200);
    expect(trig.headers.get('content-type')).toBe('application/trig');
    expect(trig.headers.get('x-cortex-export-source')).toBe('trig');
    const text = await trig.text();
    expect(text).toContain('<http://x/g> {');
    expect(text).toContain('"o"');
  });

  it('refuses a missing name, unknown format, kind mismatch, bad variant and unmatched Accept', async () => {
    const { server } = await serve();
    const noName = await fetch(`${server.url}/api/convert?format=csv`, {
      method: 'POST',
      body: 'a\n1\n',
    });
    expect(noName.status).toBe(400);
    expect(await noName.json()).toEqual({
      error: 'convert needs a non-blank name query parameter',
    });

    const unknown = await fetch(`${server.url}/api/convert?name=a.csv&format=unknown`, {
      method: 'POST',
      body: 'a\n1\n',
    });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({
      error: 'format "unknown" is not exported by cortex-io',
    });

    const mismatch = await fetch(`${server.url}/api/convert?name=a.csv&format=turtle`, {
      method: 'POST',
      body: 'a\n1\n',
    });
    expect(mismatch.status).toBe(400);
    expect(await mismatch.json()).toEqual({
      error: 'format "turtle" needs the "graph" input kind, the upload converted to "table"',
    });

    const turtle = '@prefix ex: <http://x/> .\nex:s ex:p "o" .\n';
    const variant = await fetch(
      `${server.url}/api/convert?name=a.ttl&format=turtle&variant=fancy`,
      {
        method: 'POST',
        body: turtle,
      },
    );
    expect(variant.status).toBe(400);
    expect(await variant.json()).toEqual({
      error: 'format "turtle" has no variant "fancy" (known: compact, full)',
    });

    const accept = await fetch(`${server.url}/api/convert?name=a.csv`, {
      method: 'POST',
      headers: { accept: 'image/png' },
      body: 'a\n1\n',
    });
    expect(accept.status).toBe(406);
    expect(await accept.json()).toEqual({
      error: 'no export format matches the Accept header for the converted table input',
    });
  });

  it('answers 422 for an upload the decoders refuse or cannot represent', async () => {
    const { server } = await serve();
    const empty = await fetch(`${server.url}/api/convert?name=empty.csv&format=csv`, {
      method: 'POST',
      body: new Uint8Array(),
    });
    expect(empty.status).toBe(422);
    const emptyBody = (await empty.json()) as { error: string };
    expect(emptyBody.error).toContain('convert refused: empty:');

    const notes = await fetch(`${server.url}/api/convert?name=notes.md&format=csv`, {
      method: 'POST',
      body: '# Title\n\nSome prose.\n',
    });
    expect(notes.status).toBe(422);
    const notesBody = (await notes.json()) as { error: string };
    expect(notesBody.error).toContain('not-representable');
  });
});
