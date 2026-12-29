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

/** Read a stored archive's member names and texts in order through its central directory. */
function readArchive(zip: Uint8Array): { name: string; text: string }[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  const members: { name: string; text: string }[] = [];
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  for (let index = 0; index < count; index += 1) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = decoder.decode(zip.slice(at + 46, at + 46 + nameLength));
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true);
    members.push({ name, text: decoder.decode(zip.slice(dataStart, dataStart + size)) });
    at += 46 + nameLength;
  }
  return members;
}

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

describe('batch convert archive', () => {
  it('answers the form checkbox with one stored ZIP download carrying the converted files', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/batch-convert`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('variant', 'full'),
        rawPart('archive', 'zip'),
        rawPart('file', TURTLE, 'dir/one.ttl'),
        rawPart('file', '', 'empty.ttl'),
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="batch-turtle.zip"',
    );
    expect(response.headers.get('x-cortex-export-format')).toBe('turtle');
    expect(response.headers.get('x-cortex-export-variant')).toBe('full');
    const zip = new Uint8Array(await response.arrayBuffer());
    expect(response.headers.get('content-length')).toBe(String(zip.length));
    const members = readArchive(zip);
    expect(members.map((member) => member.name)).toEqual(['one.ttl']);
    expect(members[0]?.text).toContain('<http://example.org/a> <http://example.org/b> "c" .');
  });

  it('takes the archive flag from the JSON route query and numbers colliding names', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/api/batch-convert?archive=zip`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('file', TURTLE, 'a.ttl'),
        rawPart('file', TURTLE, 'sub/a.ttl'),
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="batch-turtle.zip"',
    );
    expect(response.headers.get('x-cortex-export-variant')).toBe('compact');
    expect(
      readArchive(new Uint8Array(await response.arrayBuffer())).map((member) => member.name),
    ).toEqual(['a.ttl', 'a-2.ttl']);
  });

  it('lets the query flag win, refuses other values and keeps a blank form flag as no archive', async () => {
    const server = await serve();
    const form = [
      rawPart('format', 'turtle'),
      rawPart('archive', 'zip'),
      rawPart('file', TURTLE, 'a.ttl'),
    ];
    const priority = await postRaw(`${server.url}/api/batch-convert?archive=txt`, rawForm(...form));
    expect(priority.status).toBe(400);
    expect(await priority.json()).toEqual({ error: 'archive must be "zip"' });

    const queryBad = await postRaw(
      `${server.url}/batch-convert?archive=txt`,
      rawForm(rawPart('format', 'turtle'), rawPart('file', TURTLE, 'a.ttl')),
    );
    expect(queryBad.status).toBe(400);
    expect(await queryBad.json()).toEqual({ error: 'archive must be "zip"' });

    const formBad = await postRaw(
      `${server.url}/api/batch-convert`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('archive', 'rar'),
        rawPart('file', TURTLE, 'a.ttl'),
      ),
    );
    expect(formBad.status).toBe(400);
    expect(await formBad.json()).toEqual({ error: 'archive must be "zip"' });

    const blank = await postRaw(
      `${server.url}/batch-convert`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('archive', ''),
        rawPart('file', TURTLE, 'a.ttl'),
      ),
    );
    expect(blank.status).toBe(200);
    expect(blank.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await blank.text()).toContain('<h1>Batch convert</h1>');
  });

  it('answers 422 when the archived batch has no converted file', async () => {
    const server = await serve();
    const refused = await postRaw(
      `${server.url}/api/batch-convert?archive=zip`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('file', '', 'empty.ttl'),
        rawPart('file', 'name,age\nAlice,30\n', 'people.csv'),
      ),
    );
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ error: 'the batch has no converted file to archive' });

    const page = await postRaw(
      `${server.url}/batch-convert`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('archive', 'zip'),
        rawPart('file', '', 'empty.ttl'),
      ),
    );
    expect(page.status).toBe(422);
    expect(await page.json()).toEqual({ error: 'the batch has no converted file to archive' });
  });
});
