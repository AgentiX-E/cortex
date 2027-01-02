/**
 * The proactive replay routes over a real socket: the form page, the multipart render, and the
 * named 400 paths (blank loop or observation lines, out-of-range thresholds, refused session ids).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'proactive-replay-key';
const BOUNDARY = 'proactive-replay-boundary';

function tile(): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'proactive replay',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: true, d4: true },
    site: 'packages/cortex-playground/src/node/server.ts',
  };
}

const roots: string[] = [];
const servers: RunningPlayground[] = [];

async function serve(): Promise<RunningPlayground> {
  const root = mkdtempSync(join(tmpdir(), 'cortex-proactive-replay-'));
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

describe('proactive replay routes', () => {
  it('serves the form page and links it from the studio', async () => {
    const server = await serve();
    const studio = await fetch(`${server.url}/studio`);
    expect(await studio.text()).toContain('<a href="/proactive">Proactive replay</a>');
    const page = await fetch(`${server.url}/proactive`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('action="/proactive"');
    expect(html).toContain('Content-Security-Policy');
  });

  it('renders the replay for a posted script, with defaults for omitted thresholds', async () => {
    const server = await serve();
    const response = await postFields(server.url + '/proactive', [
      ['loops', 'send the expense report\nbook the flight'],
      ['observations', 'the expense report is due friday'],
    ]);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('Proactive replay result');
    expect(html).toContain('<code>speak</code>');
    expect(html).toContain('loop-1');
    expect(html).toContain('threshold 0.5');
    expect(html).toContain('overlap 0.4');
    expect(html).toContain('replay');
  });

  it('honours explicit session and thresholds and refuses blank or out-of-range input by name', async () => {
    const server = await serve();
    const ok = await postFields(server.url + '/proactive', [
      ['session', 'session-1'],
      ['loops', 'send the expense report'],
      ['observations', 'the expense report is due friday'],
      ['threshold', '0.9'],
      ['overlap', '0.1'],
    ]);
    expect(ok.status).toBe(200);
    const okHtml = await ok.text();
    expect(okHtml).toContain('session-1');
    expect(okHtml).toContain('threshold 0.9');
    expect(okHtml).toContain('overlap 0.1');

    const noLoops = await postFields(server.url + '/proactive', [['observations', 'x']]);
    expect(noLoops.status).toBe(400);
    expect(await noLoops.text()).toContain('at least one open loop line');

    const noObservations = await postFields(server.url + '/proactive', [['loops', 'x']]);
    expect(noObservations.status).toBe(400);
    expect(await noObservations.text()).toContain('at least one observation line');

    const badThreshold = await postFields(server.url + '/proactive', [
      ['loops', 'x'],
      ['observations', 'y'],
      ['threshold', '2'],
    ]);
    expect(badThreshold.status).toBe(400);
    expect(await badThreshold.text()).toContain('threshold must be a number between 0 and 1');

    const badOverlap = await postFields(server.url + '/proactive', [
      ['loops', 'x'],
      ['observations', 'y'],
      ['overlap', 'nope'],
    ]);
    expect(badOverlap.status).toBe(400);
    expect(await badOverlap.text()).toContain('overlap must be a number between 0 and 1');

    const badSession = await postFields(server.url + '/proactive', [
      ['session', 'alice@example.com'],
      ['loops', 'x'],
      ['observations', 'y'],
    ]);
    expect(badSession.status).toBe(400);
    expect(await badSession.text()).toContain('session id refused');
  });
});
