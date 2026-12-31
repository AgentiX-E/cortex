/**
 * The consolidation routes over a real socket: the form page and its studio link, the multipart
 * HTML outcome page, the JSON attachment, the refused reading page, the 400 paths and the JSON
 * API route with its name parameter.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'consolidation-test-key';
const NOW = 1_767_225_600_000;
const DAY = 86_400_000;

function tile(): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'consolidation',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: true, d4: true },
    site: 'packages/cortex-playground/src/node/server.ts',
  };
}

const roots: string[] = [];
const servers: RunningPlayground[] = [];

async function serve(): Promise<RunningPlayground> {
  const root = mkdtempSync(join(tmpdir(), 'cortex-consolidate-'));
  roots.push(root);
  const server = await startPlaygroundServer({
    tiles: [tile()],
    approvalKey: KEY,
    store: openQueueFile(join(root, 'queue.json')),
  });
  servers.push(server);
  return server;
}

afterEach(async () => {
  while (servers.length > 0) await (servers.pop() as RunningPlayground).close();
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

const SNAPSHOT = JSON.stringify({
  now: NOW,
  memories: [
    { id: 'alpha', stability: 2, difficulty: 5, lastAccessedAt: NOW - 2 * DAY },
    { id: 'beta', stability: 1, difficulty: 5, lastAccessedAt: NOW - 10 * DAY },
  ],
  accesses: [{ memoryId: 'alpha', outcome: 'success', at: NOW, coactiveWith: ['beta'] }],
});

describe('consolidation routes', () => {
  it('serves the form page and links it from the studio', async () => {
    const server = await serve();
    const studio = await fetch(`${server.url}/studio`);
    expect(studio.status).toBe(200);
    expect(await studio.text()).toContain('<a href="/consolidate">Memory consolidation</a>');

    const page = await fetch(`${server.url}/consolidate`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await page.text();
    expect(html).toContain('<title>Cortex playground — memory consolidation</title>');
    expect(html).toContain('<h1>Memory consolidation</h1>');
    expect(html).toContain(
      '<form method="post" action="/consolidate" enctype="multipart/form-data">',
    );
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<option value="json">JSON reading download</option>');
    expect(html).toContain('<button type="submit">Consolidate</button>');
    expect(html).not.toContain('<script');
  });

  it('runs an uploaded snapshot as the HTML outcome page', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([SNAPSHOT], { type: 'application/json' }), 'store.json');
    const response = await fetch(`${server.url}/consolidate`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<h1>Memory consolidation</h1>');
    expect(html).toContain('<p class="pg-file">store.json</p>');
    expect(html).toContain('class="pg-svg"');
    expect(html).toContain('<figcaption>Memory consolidation: ');
    expect(html).toContain('<h2>Memories</h2><ol class="pg-memories">');
    expect(html).toContain('<code>beta</code>');
    expect(html).toContain('forgotten');
    expect(html).toContain('<h2>Edges</h2><ol class="pg-edges">');
    expect(html).not.toContain('<script');
  });

  it('serves the JSON attachment when the form asks for json', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([SNAPSHOT], { type: 'application/json' }), 'store.json');
    form.set('format', 'json');
    const response = await fetch(`${server.url}/consolidate`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="consolidate.json"',
    );
    const payload = (await response.json()) as {
      consolidation: { ok: boolean; forgotten: number; memoryCount: number };
    };
    expect(payload.consolidation.ok).toBe(true);
    expect(payload.consolidation.memoryCount).toBe(2);
    expect(payload.consolidation.forgotten).toBe(1);
  });

  it('renders a refused snapshot through the same HTML route', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob(['{oops'], { type: 'application/json' }), 'bad.json');
    const response = await fetch(`${server.url}/consolidate`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('The snapshot was refused.');
    expect(html).toContain('malformed-json');
    expect(html).not.toContain('<h2>Memories</h2>');
  });

  it('refuses a form without a file part', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('format', 'html');
    const response = await fetch(`${server.url}/consolidate`, { method: 'POST', body: form });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('the form needs a \\"file\\" field');
  });

  it('answers the JSON API route over a raw snapshot body', async () => {
    const server = await serve();
    const response = await fetch(`${server.url}/api/consolidate?name=store.json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: SNAPSHOT,
    });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      consolidation: { ok: boolean; fileName: string; tenant: string; strengthened: number };
    };
    expect(payload.consolidation.ok).toBe(true);
    expect(payload.consolidation.fileName).toBe('store.json');
    expect(payload.consolidation.tenant).not.toBe('');
    expect(payload.consolidation.strengthened).toBe(1);

    const refused = await fetch(`${server.url}/api/consolidate?name=bad.json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{oops',
    });
    expect(refused.status).toBe(200);
    const refusedPayload = (await refused.json()) as {
      consolidation: { ok: boolean; refusals: { reason: string }[] };
    };
    expect(refusedPayload.consolidation.ok).toBe(false);
    expect(refusedPayload.consolidation.refusals[0]?.reason).toBe('malformed-json');
  });

  it('refuses a JSON API request without a name', async () => {
    const server = await serve();
    const response = await fetch(`${server.url}/api/consolidate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: SNAPSHOT,
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('consolidate needs a non-blank name query parameter');
  });
});

const SCHEDULE = JSON.stringify({
  memories: [
    { id: 'alpha', stability: 2, difficulty: 5, lastAccessedAt: NOW - 2 * DAY },
    { id: 'beta', stability: 1, difficulty: 5, lastAccessedAt: NOW - 10 * DAY },
  ],
  steps: [
    {
      now: NOW,
      accesses: [{ memoryId: 'alpha', outcome: 'success', at: NOW, coactiveWith: ['beta'] }],
    },
    { now: NOW + 2 * DAY, accesses: [{ memoryId: 'beta', outcome: 'success', at: NOW + 2 * DAY }] },
  ],
});

describe('consolidation schedule routes', () => {
  it('runs an uploaded schedule as the HTML survivor page', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([SCHEDULE], { type: 'application/json' }), 'schedule.json');
    const response = await fetch(`${server.url}/consolidate`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<h1>Memory consolidation schedule</h1>');
    expect(html).toContain('<p class="pg-file">schedule.json</p>');
    expect(html).toContain('class="pg-svg"');
    expect(html).toContain('<h2>Steps</h2><ol class="pg-steps">');
    expect(html).toContain('step 1 · +0.0d · retained 1 of 2 · forgotten 1');
    expect(html).toContain('<li class="pg-survivor"><code>alpha</code></li>');
    expect(html).not.toContain('<script');
  });

  it('serves a schedule as its own JSON attachment', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([SCHEDULE], { type: 'application/json' }), 'schedule.json');
    form.set('format', 'json');
    const response = await fetch(`${server.url}/consolidate`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="consolidate-schedule.json"',
    );
    const payload = (await response.json()) as {
      schedule: { ok: boolean; steps: unknown[]; survivors: string[]; skippedAccesses: number };
    };
    expect(payload.schedule.ok).toBe(true);
    expect(payload.schedule.steps).toHaveLength(2);
    expect(payload.schedule.survivors).toEqual(['alpha']);
    expect(payload.schedule.skippedAccesses).toBe(1);
  });

  it('renders a refused schedule through the same HTML route', async () => {
    const server = await serve();
    const form = new FormData();
    form.set(
      'file',
      new Blob(['{"memories": [], "steps": []}'], { type: 'application/json' }),
      'empty.json',
    );
    const response = await fetch(`${server.url}/consolidate`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('The schedule was refused.');
    expect(html).toContain('invalid-steps');
    expect(html).not.toContain('<h2>Steps</h2>');
  });

  it('answers the JSON API route with a schedule reading', async () => {
    const server = await serve();
    const response = await fetch(`${server.url}/api/consolidate?name=schedule.json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: SCHEDULE,
    });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      schedule: { ok: boolean; fileName: string; skippedAccesses: number };
    };
    expect(payload.schedule.ok).toBe(true);
    expect(payload.schedule.fileName).toBe('schedule.json');
    expect(payload.schedule.skippedAccesses).toBe(1);
  });
});
