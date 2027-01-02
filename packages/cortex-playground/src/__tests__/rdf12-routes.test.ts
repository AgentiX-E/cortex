/**
 * The RDF 1.2 workbench routes over a real socket: the studio link, the form page, a 1.2 upload,
 * a refused non-graph upload and the named 400 paths.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'rdf12-test-key';
const BOUNDARY = 'rdf12-boundary';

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
  const root = mkdtempSync(join(tmpdir(), 'cortex-rdf12-'));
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

const TTL_12 = [
  '@version "1.2" .',
  '@prefix ex: <http://example.org/> .',
  'ex:s ex:claims <<( ex:a ex:p "chat"@en--ltr )>> .',
  '',
].join('\n');

describe('RDF 1.2 workbench routes', () => {
  it('serves the form and links it from the studio', async () => {
    const server = await serve();
    const studio = await fetch(`${server.url}/studio`);
    expect(studio.status).toBe(200);
    expect(await studio.text()).toContain('<a href="/rdf12">RDF 1.2</a>');
    const page = await fetch(`${server.url}/rdf12`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('action="/rdf12"');
    expect(html).toContain('name="file"');
    expect(html).not.toContain('<script');
  });

  it('renders the surface and the six exports for a 1.2 upload', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/rdf12`,
      rawForm(rawFilePart('file', TTL_12, 'sample.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>RDF 1.2 workbench</h1>');
    expect(html).toContain('sample.ttl');
    expect(html).toContain('Triple terms');
    expect(html).toContain('&lt;&lt;( &lt;http://example.org/a&gt;');
    expect(html).toContain('Canonical N-Quads (canonical variant)');
    expect(html).toContain('<pre class="pg-converted">');
    expect(html).toContain('<h2>Standard versus canonical</h2>');
    expect(html).toContain('<code>VERSION &quot;1.2&quot;</code>');
    expect(html).not.toContain('<script');
  });

  it('renders the refusal page for a non-graph upload', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/rdf12`,
      rawForm(rawFilePart('file', 'a,b\n1,2\n', 'rows.csv')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('not-graph:');
    expect(html).toContain('The upload did not decode into an RDF graph.');
  });

  it('refuses a missing file field and a file field without a filename', async () => {
    const server = await serve();
    const missing = await postRaw(
      `${server.url}/rdf12`,
      rawForm(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="x"\r\n\r\n1\r\n`),
    );
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: 'the form needs a "file" field' });
    const noName = await postRaw(
      `${server.url}/rdf12`,
      rawForm(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"\r\n\r\nabc\r\n`),
    );
    expect(noName.status).toBe(400);
    expect(await noName.json()).toEqual({ error: 'the "file" field needs a filename' });
  });
});
