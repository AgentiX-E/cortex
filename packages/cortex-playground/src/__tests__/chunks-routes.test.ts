/**
 * The chunk routes over a real socket: the form page, the multipart HTML chunk list, the JSON
 * route, a refused decode and the named 400 paths.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'chunks-test-key';
const BOUNDARY = 'chunks-boundary';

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

async function serve(): Promise<RunningPlayground> {
  const root = mkdtempSync(join(tmpdir(), 'cortex-chunks-'));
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

function rawForm(...parts: string[]): string {
  return parts.join('') + `--${BOUNDARY}--\r\n`;
}

function rawFilePart(name: string, content: string, fileName: string): string {
  return (
    `--${BOUNDARY}\r\n` +
    `Content-Disposition: form-data; name="${name}"; filename="${fileName}"\r\n` +
    'Content-Type: text/plain\r\n\r\n' +
    `${content}\r\n`
  );
}

async function postRaw(url: string, body: string): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    body,
  });
}

const TURTLE = '@prefix ex: <http://example.org/> .\nex:a ex:b "c" .\n';

describe('chunk routes', () => {
  it('serves the no-script chunk form and links it from the studio', async () => {
    const server = await serve();
    const studio = await fetch(`${server.url}/studio`);
    expect(studio.status).toBe(200);
    expect(await studio.text()).toContain('<a href="/chunks">Chunks</a>');

    const page = await fetch(`${server.url}/chunks`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('action="/chunks"');
    expect(html).toContain('name="file"');
    expect(html).toContain('Content-Security-Policy');
    expect(html).not.toContain('<script');
  });

  it('answers the multipart upload with the rendered chunk list', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/chunks`,
      rawForm(rawFilePart('file', TURTLE, 'sample.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>Chunks</h1>');
    expect(html).toContain('sample.ttl');
    expect(html).toContain('<ol class="pg-chunks">');
    expect(html).toContain('<span class="pg-kind">symbol</span>');
  });

  it('refuses a multipart upload without the file field, and one without a filename', async () => {
    const server = await serve();
    const missing = await postRaw(
      `${server.url}/chunks`,
      rawForm('--' + BOUNDARY + '\r\nContent-Disposition: form-data; name="x"\r\n\r\n1\r\n'),
    );
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: 'the form needs a "file" field' });

    const noName = await postRaw(
      `${server.url}/chunks`,
      rawForm(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"\r\n\r\nabc\r\n`),
    );
    expect(noName.status).toBe(400);
    expect(await noName.json()).toEqual({ error: 'the "file" field needs a filename' });
  });

  it('ignores unrelated fields in a multipart body sent to the page route', async () => {
    const server = await serve();
    const body = rawForm(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="note"\r\n\r\nignored\r\n`,
      rawFilePart('file', TURTLE, 'sample.ttl'),
    );
    const response = await postRaw(`${server.url}/chunks`, body);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<ol class="pg-chunks">');
    expect(html).toContain('sample.ttl');
    expect(html).not.toContain('>ignored<');
  });

  it('serves the JSON reading from raw bytes and names a missing or blank name', async () => {
    const server = await serve();
    const ok = await fetch(`${server.url}/api/chunks?name=sample.ttl`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: TURTLE,
    });
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as { reading: { ok: boolean; fileName: string } };
    expect(payload.reading.ok).toBe(true);
    expect(payload.reading.fileName).toBe('sample.ttl');

    const blank = await fetch(`${server.url}/api/chunks?name=%20`, {
      method: 'POST',
      body: TURTLE,
    });
    expect(blank.status).toBe(400);
    expect(await blank.json()).toEqual({
      error: 'chunks needs a non-blank name query parameter',
    });

    const missing = await fetch(`${server.url}/api/chunks`, { method: 'POST', body: TURTLE });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({
      error: 'chunks needs a non-blank name query parameter',
    });
  });

  it('answers an undecodable upload with a refused reading and names the non-multipart case', async () => {
    const server = await serve();
    const refused = await fetch(`${server.url}/api/chunks?name=empty.ttl`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '',
    });
    expect(refused.status).toBe(200);
    const payload = (await refused.json()) as {
      reading: { ok: boolean; refusals: { reason: string }[] };
    };
    expect(payload.reading.ok).toBe(false);
    expect(payload.reading.refusals.length).toBeGreaterThan(0);

    const bad = await fetch(`${server.url}/chunks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(bad.status).toBe(400);
    expect((await bad.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining('multipart/form-data refused'),
    });
  });
});
