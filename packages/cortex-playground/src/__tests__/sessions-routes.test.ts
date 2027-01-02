/**
 * The session panel routes over a real socket: the form page, the multipart render with the
 * recomputed digest and panels, the degraded badge, and every named 400 path.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'session-panel-key';
const BOUNDARY = 'session-panel-boundary';

function tile(): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'session panel',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: true, d4: true },
    site: 'packages/cortex-playground/src/node/server.ts',
  };
}

const roots: string[] = [];
const servers: RunningPlayground[] = [];

async function serve(): Promise<RunningPlayground> {
  const root = mkdtempSync(join(tmpdir(), 'cortex-session-panel-'));
  roots.push(root);
  const server = await startPlaygroundServer({
    tiles: [tile()],
    approvalKey: KEY,
    store: openQueueFile(join(root, 'queue.json')),
    env: {},
  });
  servers.push(server);
  return server;
}

afterEach(async () => {
  while (servers.length > 0) await (servers.pop() as RunningPlayground).close();
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

function field(name: string, value: string): string {
  return (
    `--${BOUNDARY}\r\n` +
    `Content-Disposition: form-data; name="${name}"\r\n` +
    'Content-Type: text/plain\r\n\r\n' +
    `${value}\r\n`
  );
}

async function postFields(url: string, parts: readonly (readonly [string, string])[]) {
  const body = parts.map(([name, value]) => field(name, value)).join('') + `--${BOUNDARY}--\r\n`;
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    body,
  });
}

const TURNS =
  'user | Please send the quarterly report by Friday.\nassistant | I will send the quarterly report.';

describe('session panel routes', () => {
  it('serves the form page and links it from the studio', async () => {
    const server = await serve();
    const studio = await fetch(`${server.url}/studio`);
    expect(await studio.text()).toContain('<a href="/sessions">Sessions</a>');
    const page = await fetch(`${server.url}/sessions`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('action="/sessions"');
    expect(html).toContain('name="degraded"');
    expect(html).toContain('Content-Security-Policy');
  });

  it('renders the recomputed summary, panels and digest for a posted transcript', async () => {
    const server = await serve();
    const response = await postFields(server.url + '/sessions', [
      ['session', 'session-1'],
      ['turns', TURNS],
      ['loops', 'open | send the quarterly report\narmed | book the flight'],
      ['evidence', 'session-1 | 2 | 0.82\nsession-0 | 1 | 0.64'],
    ]);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('Session panel');
    expect(html).toContain('Session continuity');
    expect(html).toContain('Sessions</h2>');
    expect(html).toContain('session-1 · 2 turns');
    expect(html).toContain('Recomputed summary');
    expect(html).toContain('Please send the quarterly report by Friday.');
    expect(html).toContain('2 evidence turns');
    expect(html).toContain('open loops');
    // The digest is the full 64 hex characters, deterministically recomputed.
    expect(html).toMatch(/digest <code>[0-9a-f]{64}<\/code>/);
    expect(html).not.toContain('degraded to session');

    const again = await postFields(server.url + '/sessions', [
      ['session', 'session-1'],
      ['turns', TURNS],
    ]);
    const digestOf = (text: string): string =>
      /digest <code>([0-9a-f]{64})<\/code>/.exec(text)?.[1] ?? '';
    expect(digestOf(await again.text())).toBe(digestOf(html));
  });

  it('shows the degraded badge, the gap badges and escapes posted summary text', async () => {
    const server = await serve();
    const response = await postFields(server.url + '/sessions', [
      ['session', ''],
      ['turns', 'user | <script>alert(1)</script> still here'],
      ['degraded', '1'],
    ]);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('degraded to session');
    expect(html).toContain('no open loops');
    expect(html).toContain('no evidence');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('session-1');
  });

  it('refuses every malformed input by name', async () => {
    const server = await serve();

    const noTurns = await postFields(server.url + '/sessions', [['session', 's-1']]);
    expect(noTurns.status).toBe(400);
    expect(await noTurns.text()).toContain('the session panel needs at least one turn line');

    const badTurn = await postFields(server.url + '/sessions', [
      ['session', 's-1'],
      ['turns', 'no separator'],
    ]);
    expect(badTurn.status).toBe(400);
    expect(await badTurn.text()).toContain('turn line 1 needs \\"role | text\\"');

    const badLoop = await postFields(server.url + '/sessions', [
      ['session', 's-1'],
      ['turns', TURNS],
      ['loops', 'someday | later'],
    ]);
    expect(badLoop.status).toBe(400);
    expect(await badLoop.text()).toContain('loop line 1 has unknown status \\"someday\\"');

    const badEvidence = await postFields(server.url + '/sessions', [
      ['session', 's-1'],
      ['turns', TURNS],
      ['evidence', 's-1 | 1 | not-a-number'],
    ]);
    expect(badEvidence.status).toBe(400);
    expect(await badEvidence.text()).toContain('evidence line 1 score must be a finite number');

    const badSession = await postFields(server.url + '/sessions', [
      ['session', 'alice@example.com'],
      ['turns', TURNS],
    ]);
    expect(badSession.status).toBe(400);
    expect(await badSession.text()).toContain('session id refused');
  });
});
