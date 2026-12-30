/**
 * The graph editor routes over a real socket: the upload form, the editor page with numbered rows
 * and a hidden carrier, the applied diff page, the Turtle download, the refused page, the JSON API
 * and every named 400 path of the form reader.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'graph-edit-test-key';
const BOUNDARY = 'graph-edit-boundary';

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
  const root = mkdtempSync(join(tmpdir(), 'cortex-graph-edit-'));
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

function rawPart(name: string, content: string, fileName?: string): string {
  const disposition = `Content-Disposition: form-data; name="${name}"${
    fileName === undefined ? '' : `; filename="${fileName}"`
  }`;
  return `--${BOUNDARY}\r\n${disposition}\r\n\r\n${content}\r\n`;
}

function rawForm(...parts: string[]): string {
  return parts.join('') + `--${BOUNDARY}--\r\n`;
}

async function postRaw(url: string, body: string): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    body,
  });
}

const TURTLE = [
  '@prefix ex: <http://example.org/> .',
  'ex:a ex:name "<script>alert(1)</script>" .',
  'ex:b ex:name "B" .',
  '',
].join('\n');

describe('graph edit routes', () => {
  it('serves the no-script upload form and links it from the studio', async () => {
    const server = await serve();
    const studio = await fetch(`${server.url}/studio`);
    expect(studio.status).toBe(200);
    expect(await studio.text()).toContain('<a href="/graph-edit">Graph editor</a>');

    const page = await fetch(`${server.url}/graph-edit`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await page.text();
    expect(html).toContain('<title>Cortex playground — graph editor</title>');
    expect(html).toContain('<h1>Graph editor</h1>');
    expect(html).toContain(
      '<form method="post" action="/graph-edit" enctype="multipart/form-data">',
    );
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).toContain('<button type="submit">Open graph editor</button>');
    expect(html).not.toContain('<script');
  });

  it('opens the editor page after an upload with numbered rows, a hidden carrier and escaped text', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(rawPart('file', TURTLE, 'people.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<title>Cortex playground — graph edit: people.ttl</title>');
    expect(html).toContain('<h1>Graph editor</h1>');
    expect(html).toContain('<p class="pg-file">people.ttl</p>');
    expect(html).toContain('<input type="checkbox" name="remove" value="1">');
    expect(html).toContain('<input type="checkbox" name="remove" value="2">');
    expect(html).toContain('<input type="hidden" name="graph"');
    expect(html).toContain('<textarea name="add" rows="3" cols="60"></textarea>');
    expect(html).toContain('<option value="turtle">Turtle download</option>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
  });

  it('applies removals and additions posted with the hidden carrier and prints the diff', async () => {
    const server = await serve();
    const carrier = [
      '<http://example.org/a> <http://example.org/name> "A" .',
      '<http://example.org/b> <http://example.org/name> "B" .',
      '',
    ].join('\n');
    const response = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(
        rawPart('graph', carrier),
        rawPart('remove', '1'),
        rawPart('add', '<http://example.org/c> <http://example.org/name> "C" .'),
      ),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h2>Removed</h2><ul class="pg-graph-removed">');
    expect(html).toContain('<h2>Added</h2><ul class="pg-graph-added">');
    expect(html).toContain('<code>http://example.org/c</code>');
    expect(html).toContain(
      '<span class="pg-graph-index">1</span> <code>http://example.org/b</code>',
    );
    expect(html).toContain('<span class="pg-graph-index">2</span>');
  });

  it('answers a Turtle download of the edited graph', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(
        rawPart('graph', '<http://example.org/a> <http://example.org/name> "A" .\n'),
        rawPart('add', '<http://example.org/c> <http://example.org/name> "C" .'),
        rawPart('format', 'turtle'),
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/turtle');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="graph-edit.ttl"',
    );
    expect(response.headers.get('x-cortex-export-format')).toBe('turtle');
    const text = await response.text();
    expect(text).toContain('<http://example.org/c>');
    expect(text).toContain('<http://example.org/a>');
  });

  it('renders a refused edit page and answers 422 for a refused Turtle download', async () => {
    const server = await serve();
    const body = rawForm(
      rawPart('graph', '<http://example.org/a> <http://example.org/name> "A" .\n'),
      rawPart('remove', '4'),
    );
    const page = await postRaw(`${server.url}/graph-edit`, body);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('The graph was not edited.');
    expect(html).toContain('row-out-of-range: row 4 is outside 1..1');

    const download = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(
        rawPart('graph', '<http://example.org/a> <http://example.org/name> "A" .\n'),
        rawPart('add', 'not a triple'),
        rawPart('format', 'turtle'),
      ),
    );
    expect(download.status).toBe(422);
    const problem = (await download.json()) as { error: string };
    expect(problem.error).toContain('graph edit refused: add-triple-invalid:');
  });

  it('draws the edit history and carries it forward in the hidden field', async () => {
    const server = await serve();
    const first = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(
        rawPart('graph', '<http://example.org/a> <http://example.org/name> "A" .\n'),
        rawPart('add', '<http://example.org/b> <http://example.org/name> "B" .'),
      ),
    );
    expect(first.status).toBe(200);
    const html = await first.text();
    expect(html).toContain('<h2>Edit history</h2><ol class="pg-graph-history">');
    expect(html).toContain('Step 1 · before 1 → after 2 · removed 0 · added 1');
    expect(html).toContain('<input type="hidden" name="history" value="[{&quot;step&quot;:1');
    const history = [
      {
        step: 1,
        before: 1,
        after: 2,
        removed: [],
        added: [
          { subject: 'http://example.org/b', predicate: 'http://example.org/name', object: '"B"' },
        ],
      },
    ];
    const second = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(
        rawPart(
          'graph',
          '<http://example.org/a> <http://example.org/name> "A" .\n<http://example.org/b> <http://example.org/name> "B" .\n',
        ),
        rawPart('history', JSON.stringify(history)),
        rawPart('remove', '2'),
      ),
    );
    expect(second.status).toBe(200);
    const page = await second.text();
    expect(page).toContain('Step 2 · before 2 → after 1 · removed 1 · added 0');
  });

  it('refuses malformed, duplicated or oversized history fields by name', async () => {
    const server = await serve();
    const bad = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(
        rawPart('graph', '<http://example.org/a> <http://example.org/p> "1" .\n'),
        rawPart('history', '{'),
      ),
    );
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain(
      'graph edit history refused: graph edit history is not valid JSON',
    );
    const duplicate = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(
        rawPart('graph', '<http://example.org/a> <http://example.org/p> "1" .\n'),
        rawPart('history', '[]'),
        rawPart('history', '[]'),
      ),
    );
    expect(duplicate.status).toBe(400);
    expect(((await duplicate.json()) as { error: string }).error).toContain(
      'more than one history field',
    );
    const oversized = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(
        rawPart('graph', '<http://example.org/a> <http://example.org/p> "1" .\n'),
        rawPart(
          'history',
          JSON.stringify(
            Array.from({ length: 21 }, () => ({ before: 0, after: 0, removed: [], added: [] })),
          ),
        ),
      ),
    );
    expect(oversized.status).toBe(400);
    expect(((await oversized.json()) as { error: string }).error).toContain(
      'holds more than 20 step(s)',
    );
  });

  it('answers the JSON API with the edit reading', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/api/graph-edit`,
      rawForm(
        rawPart('file', TURTLE, 'people.ttl'),
        rawPart('remove', '1'),
        rawPart('add', '<http://example.org/c> <http://example.org/name> "C" .'),
      ),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      edit: {
        ok: boolean;
        before: number;
        after: number;
        removed: readonly unknown[];
        added: readonly unknown[];
      };
    };
    expect(body.edit.ok).toBe(true);
    expect(body.edit.before).toBe(2);
    expect(body.edit.after).toBe(2);
    expect(body.edit.removed.length).toBe(1);
    expect(body.edit.added.length).toBe(1);
  });

  it('names every 400 path of the form reader', async () => {
    const server = await serve();
    const nonMultipart = await fetch(`${server.url}/graph-edit`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'x',
    });
    expect(nonMultipart.status).toBe(400);
    expect(((await nonMultipart.json()) as { error: string }).error).toContain(
      'multipart/form-data refused',
    );

    const noSource = await postRaw(`${server.url}/graph-edit`, rawForm(rawPart('add', 'x')));
    expect(noSource.status).toBe(400);
    expect(((await noSource.json()) as { error: string }).error).toBe(
      'graph edit needs a "file" upload or a "graph" field',
    );

    const twoFiles = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(rawPart('file', TURTLE, 'a.ttl'), rawPart('file', TURTLE, 'b.ttl')),
    );
    expect(twoFiles.status).toBe(400);
    expect(((await twoFiles.json()) as { error: string }).error).toBe(
      'the form carries more than one file field',
    );

    const nameless = await postRaw(`${server.url}/graph-edit`, rawForm(rawPart('file', TURTLE)));
    expect(nameless.status).toBe(400);
    expect(((await nameless.json()) as { error: string }).error).toBe(
      'the "file" field needs a filename',
    );

    const badRow = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(rawPart('graph', ''), rawPart('remove', 'abc')),
    );
    expect(badRow.status).toBe(400);
    expect(((await badRow.json()) as { error: string }).error).toBe(
      'graph edit row "abc" is not a positive integer',
    );

    const badFormat = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(rawPart('graph', ''), rawPart('format', 'jsonld')),
    );
    expect(badFormat.status).toBe(400);
    expect(((await badFormat.json()) as { error: string }).error).toBe(
      'graph edit format "jsonld" is not html or turtle',
    );
  });

  it('answers the JSON API for a carrier graph and ignores an unknown form field', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/api/graph-edit`,
      rawForm(
        rawPart('graph', '<http://example.org/a> <http://example.org/p> "1" .\n'),
        rawPart('note', 'ignored'),
        rawPart('add', '<http://example.org/b> <http://example.org/p> "2" .'),
      ),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { edit: { ok: boolean; after: number } };
    expect(body.edit.ok).toBe(true);
    expect(body.edit.after).toBe(2);
  });

  it('shows the empty-graph note when the carrier graph has no triples', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/graph-edit`,
      rawForm(rawPart('graph', ''), rawPart('remove', '')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('The graph has no triples yet; add N-Triples lines to start it.');
  });
});
