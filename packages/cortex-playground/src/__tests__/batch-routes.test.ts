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

describe('batch convert routes', () => {
  it('serves the no-script batch convert form and links both batch pages from the studio', async () => {
    const server = await serve();
    const studio = await (await fetch(`${server.url}/studio`)).text();
    expect(studio).toContain('<a href="/batch-convert">Batch convert</a>');
    expect(studio).toContain('<a href="/batch-validate">Batch validation</a>');

    const page = await fetch(`${server.url}/batch-convert`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await page.text();
    expect(html).toContain('<title>Cortex playground — batch convert</title>');
    expect(html).toContain('action="/batch-convert"');
    expect(html).toContain('name="file" multiple required');
    expect(html).toContain('<select name="format">');
    expect(html).not.toContain('<script');
  });

  it('converts every file of a batch and lists refusals beside the artifacts', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/batch-convert`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('variant', 'full'),
        rawPart('note', 'ignored'),
        rawPart('file', TURTLE, 'good.ttl'),
        rawPart('file', '', 'empty.ttl'),
      ),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>Batch convert</h1>');
    expect(html).toContain('2 file(s) to turtle (full): 1 converted, 1 refused');
    expect(html).toContain('good.ttl');
    expect(html).toContain('<span class="pg-badge">turtle → turtle</span>');
    expect(html).toContain('<summary>converted.ttl</summary>');
    expect(html).toContain('empty.ttl');
    expect(html).toContain('<span class="pg-badge">refused</span>');
    expect(html).not.toContain('>ignored<');
    expect(html).not.toContain('<script');
  });

  it('truncates a long artifact in the page and returns the whole text over the JSON route', async () => {
    const server = await serve();
    const long = '@prefix ex: <http://example.org/> .\nex:a ex:b "' + 'y'.repeat(2100) + '" .\n';
    const api = await postRaw(
      `${server.url}/api/batch-convert`,
      rawForm(rawPart('format', 'turtle'), rawPart('file', long, 'long.ttl')),
    );
    expect(api.status).toBe(200);
    const payload = (await api.json()) as {
      batchConvert: {
        tenant: string;
        format: string;
        variant: string;
        converted: number;
        refused: number;
        bytes: number;
        files: { ok: boolean; fileName: string; text?: string }[];
      };
    };
    const text = payload.batchConvert.files[0]?.text ?? '';
    expect(payload.batchConvert).toMatchObject({
      tenant: 'portal',
      format: 'turtle',
      variant: 'compact',
      converted: 1,
      refused: 0,
    });
    expect(payload.batchConvert.bytes).toBe(text.length);
    expect(text).toContain('y'.repeat(2100));

    const page = await postRaw(
      `${server.url}/batch-convert`,
      rawForm(rawPart('format', 'turtle'), rawPart('file', long, 'long.ttl')),
    );
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(`showing the first 2000 of ${String(text.length)} character(s).`);
    expect(html).not.toContain('y'.repeat(2001));
  });

  it('names each refusal of the batch convert route by name', async () => {
    const server = await serve();

    const plain = await fetch(`${server.url}/api/batch-convert`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: TURTLE,
    });
    expect(plain.status).toBe(400);
    expect(((await plain.json()) as { error: string }).error).toMatch(
      /^multipart\/form-data refused: /,
    );

    const noName = await postRaw(
      `${server.url}/batch-convert`,
      rawForm(rawPart('format', 'turtle'), rawPart('file', TURTLE)),
    );
    expect(noName.status).toBe(400);
    expect(await noName.json()).toEqual({ error: 'the "file" field needs a filename' });

    const empty = await postRaw(
      `${server.url}/api/batch-convert`,
      rawForm(rawPart('format', 'turtle')),
    );
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: 'the form needs at least one "file" field' });

    const noFormat = await postRaw(
      `${server.url}/api/batch-convert`,
      rawForm(rawPart('file', TURTLE, 'a.ttl')),
    );
    expect(noFormat.status).toBe(400);
    expect(await noFormat.json()).toEqual({ error: 'batch convert needs a "format" field' });

    const unknownFormat = await postRaw(
      `${server.url}/api/batch-convert`,
      rawForm(rawPart('format', 'nope'), rawPart('file', TURTLE, 'a.ttl')),
    );
    expect(unknownFormat.status).toBe(400);
    expect(await unknownFormat.json()).toEqual({
      error: 'format "nope" is not exported by cortex-io',
    });

    const badVariant = await postRaw(
      `${server.url}/api/batch-convert`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('variant', 'huge'),
        rawPart('file', TURTLE, 'a.ttl'),
      ),
    );
    expect(badVariant.status).toBe(400);
    expect(await badVariant.json()).toEqual({
      error: 'format "turtle" has no variant "huge" (known: compact, full)',
    });

    const many = Array.from({ length: MAX_BATCH_FILES + 1 }, (_unused, index) =>
      rawPart('file', TURTLE, `f${String(index)}.ttl`),
    );
    const past = await postRaw(
      `${server.url}/api/batch-convert`,
      rawForm(rawPart('format', 'turtle'), ...many),
    );
    expect(past.status).toBe(400);
    expect(await past.json()).toEqual({
      error: `batch carries more than ${String(MAX_BATCH_FILES)} files`,
    });
  });
});
