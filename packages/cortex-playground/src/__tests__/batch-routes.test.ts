/**
 * The batch routes over a real socket: the form page, the multipart HTML list, the JSON route and
 * the four named 400 paths of the batch reader.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { MAX_BATCH_FILES } from '../index.js';
import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'batch-test-key';
const BOUNDARY = 'batch-boundary';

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
  const root = mkdtempSync(join(tmpdir(), 'cortex-batch-'));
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

function rawPart(name: string, content: string, fileName?: string): string {
  const disposition = `Content-Disposition: form-data; name="${name}"${
    fileName === undefined ? '' : `; filename="${fileName}"`
  }`;
  return `--${BOUNDARY}\r\n${disposition}\r\n\r\n${content}\r\n`;
}

async function postRaw(url: string, body: string): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    body,
  });
}

const TURTLE = '@prefix ex: <http://example.org/> .\nex:a ex:b "c" .\n';

describe('batch routes', () => {
  it('serves the no-script batch form and links it from the studio', async () => {
    const server = await serve();
    const studio = await fetch(`${server.url}/studio`);
    expect(await studio.text()).toContain('<a href="/batch">Batch</a>');

    const page = await fetch(`${server.url}/batch`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('action="/batch"');
    expect(html).toContain('name="file" multiple required');
    expect(html).not.toContain('<script');
  });

  it('answers the multipart batch with the rendered list and ignores other fields', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/batch`,
      rawForm(
        rawPart('note', 'ignored'),
        rawPart('file', TURTLE, 'good.ttl'),
        rawPart('file', '', 'empty.ttl'),
      ),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>Batch</h1>');
    expect(html).toContain('2 file(s): 1 accepted, 1 refused');
    expect(html).toContain('good.ttl');
    expect(html).toContain('empty.ttl');
    expect(html).not.toContain('>ignored<');
  });

  it('answers the JSON batch route with readings and the portal tenant', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/api/batch`,
      rawForm(rawPart('file', TURTLE, 'good.ttl'), rawPart('file', TURTLE, 'second.ttl')),
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      batch: { tenant: string; accepted: number; refused: number; chunks: number };
    };
    expect(payload.batch.tenant).toBe('portal');
    expect(payload.batch.accepted).toBe(2);
    expect(payload.batch.refused).toBe(0);
    expect(payload.batch.chunks).toBeGreaterThan(0);
  });

  it('names each refusal: non-multipart, filename, empty batch and the cap', async () => {
    const server = await serve();

    const plain = await fetch(`${server.url}/api/batch`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: TURTLE,
    });
    expect(plain.status).toBe(400);
    const plainBody = (await plain.json()) as { error: string };
    expect(plainBody.error).toMatch(/^multipart\/form-data refused: /);

    const noName = await postRaw(`${server.url}/batch`, rawForm(rawPart('file', TURTLE)));
    expect(noName.status).toBe(400);
    expect(await noName.json()).toEqual({ error: 'the "file" field needs a filename' });

    const empty = await postRaw(`${server.url}/api/batch`, rawForm(rawPart('note', 'x')));
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: 'the form needs at least one "file" field' });

    const many = Array.from({ length: MAX_BATCH_FILES + 1 }, (_unused, index) =>
      rawPart('file', TURTLE, `f${String(index)}.ttl`),
    );
    const past = await postRaw(`${server.url}/api/batch`, rawForm(...many));
    expect(past.status).toBe(400);
    expect(await past.json()).toEqual({
      error: `batch carries more than ${String(MAX_BATCH_FILES)} files`,
    });
  });
});
