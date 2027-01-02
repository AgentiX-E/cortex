/**
 * Per-file progress: the `onProgress` callbacks of the batch readers and the Server-Sent Events
 * form of every batch route. A stream request carries one `start` and one `done` frame per file,
 * then one `complete` frame carrying the whole reading, and closes.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { readBatch, batchConvert } from '../index.js';
import { readValidationBatch } from '../index.js';
import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'batch-stream-test-key';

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
  const root = mkdtempSync(join(tmpdir(), 'cortex-batch-stream-'));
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

const TURTLE = '@prefix ex: <http://example.org/> .\nex:a ex:b "c" .\n';
const SHAPES_TTL = [
  '@prefix sh: <http://www.w3.org/ns/shacl#> .',
  '@prefix ex: <http://example.org/> .',
  'ex:PersonShape a sh:NodeShape ;',
  '  sh:targetClass ex:Person ;',
  '  sh:property ex:NameShape .',
  'ex:NameShape a sh:PropertyShape ;',
  '  sh:path ex:name ;',
  '  sh:minCount 1 .',
  '',
].join('\n');
const BAD_DATA = '@prefix ex: <http://example.org/> .\nex:alice a ex:Person .\n';

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

type Frame = Record<string, unknown>;

function framesOf(text: string): Frame[] {
  expect(text.endsWith('\n\n')).toBe(true);
  return text
    .split('\n\n')
    .filter((frame) => frame !== '')
    .map((frame) => {
      expect(frame.startsWith('data: ')).toBe(true);
      return JSON.parse(frame.slice('data: '.length)) as Frame;
    });
}

function formOf(entries: readonly (readonly [string, Blob, string])[]): FormData {
  const form = new FormData();
  for (const [name, blob, fileName] of entries) form.append(name, blob, fileName);
  return form;
}

async function postStream(
  url: string,
  form: FormData,
  accept = 'text/event-stream',
): Promise<Response> {
  return fetch(url, { method: 'POST', headers: { accept }, body: form });
}

describe('batch progress callbacks', () => {
  it('reports one start and one done event per read file, with the file outcome', async () => {
    const events: Frame[] = [];
    const reading = await readBatch(
      [
        { fileName: 'good.ttl', bytes: bytes(TURTLE) },
        { fileName: 'empty.ttl', bytes: bytes('') },
      ],
      'acme',
      (event) => events.push({ ...event }),
    );
    expect(reading.accepted).toBe(1);
    expect(events).toEqual([
      { index: 1, total: 2, fileName: 'good.ttl', phase: 'start' },
      { index: 1, total: 2, fileName: 'good.ttl', phase: 'done', ok: true },
      { index: 2, total: 2, fileName: 'empty.ttl', phase: 'start' },
      { index: 2, total: 2, fileName: 'empty.ttl', phase: 'done', ok: false },
    ]);
  });

  it('reports conversion progress for converted, refused and input-kind files', async () => {
    const events: Frame[] = [];
    const reading = await batchConvert(
      [
        { fileName: 'good.ttl', bytes: bytes(TURTLE) },
        { fileName: 'empty.ttl', bytes: bytes('') },
        { fileName: 'people.csv', bytes: bytes('name,age\nAlice,30\n') },
      ],
      'turtle',
      { onProgress: (event) => events.push({ ...event }) },
    );
    expect(reading.converted).toBe(1);
    expect(reading.refused).toBe(2);
    expect(events).toEqual([
      { index: 1, total: 3, fileName: 'good.ttl', phase: 'start' },
      { index: 1, total: 3, fileName: 'good.ttl', phase: 'done', ok: true },
      { index: 2, total: 3, fileName: 'empty.ttl', phase: 'start' },
      { index: 2, total: 3, fileName: 'empty.ttl', phase: 'done', ok: false },
      { index: 3, total: 3, fileName: 'people.csv', phase: 'start' },
      { index: 3, total: 3, fileName: 'people.csv', phase: 'done', ok: false },
    ]);
  });

  it('reports validation progress for validated files and stops before a refused shapes file', async () => {
    const events: Frame[] = [];
    const shapes = { fileName: 'shapes.ttl', bytes: bytes(SHAPES_TTL) };
    const reading = await readValidationBatch(
      shapes,
      [
        { fileName: 'data.ttl', bytes: bytes(BAD_DATA) },
        { fileName: 'empty.ttl', bytes: bytes('') },
      ],
      undefined,
      undefined,
      undefined,
      (event) => events.push({ ...event }),
    );
    expect(reading.ok).toBe(true);
    expect(events).toEqual([
      { index: 1, total: 2, fileName: 'data.ttl', phase: 'start' },
      { index: 1, total: 2, fileName: 'data.ttl', phase: 'done', ok: true },
      { index: 2, total: 2, fileName: 'empty.ttl', phase: 'start' },
      { index: 2, total: 2, fileName: 'empty.ttl', phase: 'done', ok: false },
    ]);

    const refusedEvents: Frame[] = [];
    const refused = await readValidationBatch(
      { fileName: 'empty-shapes.ttl', bytes: bytes('') },
      [{ fileName: 'data.ttl', bytes: bytes(BAD_DATA) }],
      undefined,
      undefined,
      undefined,
      (event) => refusedEvents.push({ ...event }),
    );
    expect(refused.ok).toBe(false);
    expect(refusedEvents).toEqual([]);
  });
});

describe('batch stream routes', () => {
  it('streams per-file frames and a complete frame for the batch upload routes', async () => {
    const server = await serve();
    const form = formOf([
      ['file', new Blob([TURTLE]), 'good.ttl'],
      ['file', new Blob(['']), 'empty.ttl'],
    ]);
    for (const path of ['/batch', '/api/batch']) {
      const response = await postStream(`${server.url}${path}`, form);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
      expect(response.headers.get('cache-control')).toBe('no-cache');
      expect(response.headers.get('x-accel-buffering')).toBe('no');
      const frames = framesOf(await response.text());
      expect(frames.slice(0, 4)).toEqual([
        { index: 1, total: 2, fileName: 'good.ttl', phase: 'start' },
        { index: 1, total: 2, fileName: 'good.ttl', phase: 'done', ok: true },
        { index: 2, total: 2, fileName: 'empty.ttl', phase: 'start' },
        { index: 2, total: 2, fileName: 'empty.ttl', phase: 'done', ok: false },
      ]);
      expect(frames[4]).toMatchObject({
        phase: 'complete',
        reading: { tenant: 'portal', accepted: 1, refused: 1 },
      });
    }
  });

  it('streams the batch convert routes and refuses an archive on a stream request', async () => {
    const server = await serve();
    const form = formOf([
      ['format', new Blob(['turtle']), 'format'],
      ['file', new Blob([TURTLE]), 'good.ttl'],
    ]);
    for (const path of ['/batch-convert', '/api/batch-convert']) {
      const response = await postStream(`${server.url}${path}`, form);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
      const frames = framesOf(await response.text());
      expect(frames[0]).toEqual({
        index: 1,
        total: 1,
        fileName: 'good.ttl',
        phase: 'start',
      });
      expect(frames[1]).toEqual({
        index: 1,
        total: 1,
        fileName: 'good.ttl',
        phase: 'done',
        ok: true,
      });
      expect(frames[2]).toMatchObject({
        phase: 'complete',
        reading: { format: 'turtle', variant: 'compact', converted: 1, refused: 0 },
      });

      const both = await postStream(`${server.url}${path}?archive=zip`, form);
      expect(both.status).toBe(400);
      expect(await both.json()).toEqual({
        error: 'a progress stream cannot be combined with an archive',
      });

      const unknown = formOf([
        ['format', new Blob(['nope']), 'format'],
        ['file', new Blob([TURTLE]), 'good.ttl'],
      ]);
      const refused = await postStream(`${server.url}${path}`, unknown);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({
        error: 'format "nope" is not exported by cortex-io',
      });
    }
  });

  it('streams the batch validation routes and refuses a format export on a stream request', async () => {
    const server = await serve();
    const form = formOf([
      ['shapes', new Blob([SHAPES_TTL]), 'shapes.ttl'],
      ['data', new Blob([BAD_DATA]), 'data.ttl'],
    ]);
    for (const path of ['/batch-validate', '/api/batch-validate']) {
      const response = await postStream(`${server.url}${path}`, form);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
      const frames = framesOf(await response.text());
      expect(frames.slice(0, 2)).toEqual([
        { index: 1, total: 1, fileName: 'data.ttl', phase: 'start' },
        { index: 1, total: 1, fileName: 'data.ttl', phase: 'done', ok: true },
      ]);
      expect(frames[2]).toMatchObject({
        phase: 'complete',
        reading: { ok: true, conformed: 0, refused: 0, results: 1 },
      });
    }

    const exported = formOf([
      ['format', new Blob(['json']), 'format'],
      ['shapes', new Blob([SHAPES_TTL]), 'shapes.ttl'],
      ['data', new Blob([BAD_DATA]), 'data.ttl'],
    ]);
    const refused = await postStream(`${server.url}/batch-validate`, exported);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: 'a progress stream cannot be combined with a "format" export',
    });
  });

  it('completes a validation stream with an ok=false reading when the shapes file is refused', async () => {
    const server = await serve();
    const form = formOf([
      ['shapes', new Blob(['']), 'empty-shapes.ttl'],
      ['data', new Blob([BAD_DATA]), 'data.ttl'],
    ]);
    const response = await postStream(`${server.url}/api/batch-validate`, form);
    expect(response.status).toBe(200);
    const frames = framesOf(await response.text());
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      phase: 'complete',
      reading: { ok: false, shapesFileName: 'empty-shapes.ttl' },
    });
  });

  it('keeps the plain HTML and JSON answers when a client accepts only those types', async () => {
    const server = await serve();
    const html = await fetch(`${server.url}/batch`, {
      method: 'POST',
      headers: { accept: 'text/html' },
      body: formOf([['file', new Blob([TURTLE]), 'good.ttl']]),
    });
    expect(html.status).toBe(200);
    expect(html.headers.get('content-type')).toBe('text/html; charset=utf-8');

    const json = await fetch(`${server.url}/api/batch`, {
      method: 'POST',
      headers: { accept: 'application/json' },
      body: formOf([['file', new Blob([TURTLE]), 'good.ttl']]),
    });
    expect(json.status).toBe(200);
    expect(json.headers.get('content-type')).toBe('application/json; charset=utf-8');
    const payload = (await json.json()) as { batch: { accepted: number } };
    expect(payload.batch.accepted).toBe(1);
  });

  it('accepts a stream type inside a list of accepted media types', async () => {
    const server = await serve();
    const response = await postStream(
      `${server.url}/api/batch`,
      formOf([['file', new Blob([TURTLE]), 'good.ttl']]),
      'text/html, text/event-stream;q=0.9',
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(framesOf(await response.text())).toHaveLength(3);
  });
});
