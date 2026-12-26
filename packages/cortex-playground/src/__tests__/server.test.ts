import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { foldRun, interruptsOf, type AguiEvent, type CapabilityTile } from '../index.js';
import {
  MAX_BODY_BYTES,
  openQueueFile,
  resumeRefusalStatus,
  startPlaygroundServer,
} from '../node/index.js';
import type { QueueStore, RunningPlayground } from '../node/index.js';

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
  options: { store?: QueueStore; now?: () => string; port?: number; host?: string } = {},
): Promise<{ server: RunningPlayground; store: QueueStore }> {
  const store = options.store ?? openQueueFile(join(scratch(), 'queue.json'));
  const server = await startPlaygroundServer({
    tiles: [tile()],
    approvalKey: KEY,
    store,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.port === undefined ? {} : { port: options.port }),
    ...(options.host === undefined ? {} : { host: options.host }),
  });
  running.push(server);
  return { server, store };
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
    const { server, store } = await serve();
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
    const { server, store } = await serve();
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
