/**
 * The inference routes over a real socket: the form page, the multipart HTML derivation page, the
 * JSON attachment, the JSON API route, the refused reading page and the 400 paths of the two-file
 * reader.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'inference-test-key';
const BOUNDARY = 'inference-boundary';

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
  const root = mkdtempSync(join(tmpdir(), 'cortex-inference-'));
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

const SHAPES_TTL = [
  '@prefix sh: <http://www.w3.org/ns/shacl#> .',
  '@prefix ex: <http://example.org/> .',
  '@prefix shnex: <http://www.w3.org/ns/shacl-node-expr#> .',
  'ex:Shape a sh:NodeShape ;',
  '  sh:targetNode ex:alice ;',
  '  sh:rule ex:r .',
  'ex:r a sh:TripleRule ;',
  '  sh:predicate ex:derived ;',
  '  sh:object [ shnex:pathValues ex:source ] .',
  '',
].join('\n');

const DATA_TTL = '@prefix ex: <http://example.org/> .\nex:alice ex:source ex:x .\n';

describe('inference routes', () => {
  it('serves the no-script inference form and links it from the studio', async () => {
    const server = await serve();
    const studio = await fetch(`${server.url}/studio`);
    expect(studio.status).toBe(200);
    expect(await studio.text()).toContain('<a href="/infer">SHACL 1.2 inference rules</a>');

    const page = await fetch(`${server.url}/infer`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await page.text();
    expect(html).toContain('<title>Cortex playground — SHACL 1.2 inference rules</title>');
    expect(html).toContain('<h1>SHACL 1.2 inference rules</h1>');
    expect(html).toContain('<form method="post" action="/infer" enctype="multipart/form-data">');
    expect(html).toContain('<input type="file" name="shapes" required>');
    expect(html).toContain('<input type="file" name="data" required>');
    expect(html).toContain('<select name="format">');
    expect(html).toContain('<option value="json">JSON reading download</option>');
    expect(html).toContain('<button type="submit">Run rules</button>');
    expect(html).not.toContain('<script');
  });

  it('runs an uploaded shapes and data pair as the HTML derivation page', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('shapes', new Blob([SHAPES_TTL], { type: 'text/turtle' }), 'shapes.ttl');
    form.set('data', new Blob([DATA_TTL], { type: 'text/turtle' }), 'data.ttl');
    const response = await fetch(`${server.url}/infer`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<h1>SHACL 1.2 inference rules</h1>');
    expect(html).toContain('<p class="pg-file">shapes: shapes.ttl · data: data.ttl</p>');
    expect(html).toContain('<h2>Rules</h2><ol class="pg-rules">');
    expect(html).toContain('<code>http://example.org/r</code>');
    expect(html).toContain('<figure class="pg-figure"><svg');
    expect(html).toContain('SHACL 1.2 rule derivation');
    expect(html).toContain('<figcaption>Rule derivation: ');
    expect(html).toContain('application(s) across 1 layer(s)');
    expect(html).toContain('<h2>Rule applications</h2><ol class="pg-applications">');
    expect(html).toContain('<h2>Inferred triples</h2><ol class="pg-triples">');
    expect(html).toContain(
      '<li class="pg-triple"><code>http://example.org/alice http://example.org/derived http://example.org/x .</code></li>',
    );
    expect(html).not.toContain('<script');
  });

  it('reports a refused reading through the same HTML route', async () => {
    const server = await serve();
    const refused = await postRaw(
      `${server.url}/infer`,
      rawForm(rawPart('shapes', '', 'empty.ttl'), rawPart('data', DATA_TTL, 'data.ttl')),
    );
    expect(refused.status).toBe(200);
    const html = await refused.text();
    expect(html).toContain('<p class="pg-empty">The inference did not run.</p>');
    expect(html).toContain('<li class="pg-refusal">shapes: empty: ');
    expect(html).not.toContain('<h2>Rules</h2>');
  });

  it('answers the JSON API route and ignores unrelated form parts', async () => {
    const server = await serve();
    const ok = await postRaw(
      `${server.url}/api/infer`,
      rawForm(
        rawPart('note', 'x'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', DATA_TTL, 'data.ttl'),
      ),
    );
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      inference: {
        ok: boolean;
        shapesFileName: string;
        dataFileName: string;
        ruleCount: number;
        rules: { id: string; kind: string }[];
        inferred: string[];
        applications: { rule: string; pass: number | null; added: string[] }[];
        failures: string[];
      };
    };
    expect(payload.inference.ok).toBe(true);
    expect(payload.inference.shapesFileName).toBe('shapes.ttl');
    expect(payload.inference.dataFileName).toBe('data.ttl');
    expect(payload.inference.ruleCount).toBe(1);
    expect(payload.inference.rules).toEqual([
      expect.objectContaining({ id: 'http://example.org/r', kind: 'triple' }),
    ]);
    expect(payload.inference.inferred).toHaveLength(1);
    expect(payload.inference.applications[0]).toEqual(
      expect.objectContaining({ rule: 'http://example.org/r', pass: 0 }),
    );
    expect(payload.inference.failures).toEqual([]);
  });

  it('downloads the reading as a JSON attachment when the form asks for format=json', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/infer`,
      rawForm(
        rawPart('format', 'json'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', DATA_TTL, 'data.ttl'),
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="inference.json"',
    );
    const payload = (await response.json()) as { inference: { ok: boolean; inferred: string[] } };
    expect(payload.inference.ok).toBe(true);
    expect(payload.inference.inferred).toHaveLength(1);
  });

  it('answers a non-multipart body and a missing file with 400', async () => {
    const server = await serve();
    const wrong = await fetch(`${server.url}/api/infer`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({
      error: 'multipart/form-data refused: content type is not multipart/form-data with a boundary',
    });

    const noData = await postRaw(
      `${server.url}/api/infer`,
      rawForm(rawPart('shapes', SHAPES_TTL, 'shapes.ttl')),
    );
    expect(noData.status).toBe(400);
    expect(await noData.json()).toEqual({
      error: 'inference needs both a "shapes" file and a "data" file',
    });

    const unnamed = await postRaw(
      `${server.url}/infer`,
      rawForm(rawPart('shapes', SHAPES_TTL), rawPart('data', DATA_TTL, 'data.ttl')),
    );
    expect(unnamed.status).toBe(400);
    expect(await unnamed.json()).toEqual({ error: 'the "shapes" field needs a filename' });
  });
});
