/**
 * The validation routes over a real socket: the form page, the multipart HTML report, the JSON
 * route, the refused validation page and every 400 path of the two-file reader.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import { MAX_BATCH_FILES } from '../index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'validation-test-key';
const BOUNDARY = 'validation-boundary';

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
  const root = mkdtempSync(join(tmpdir(), 'cortex-validation-'));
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
  'ex:PersonShape a sh:NodeShape ;',
  '  sh:targetClass ex:Person ;',
  '  sh:property ex:NameShape .',
  'ex:NameShape a sh:PropertyShape ;',
  '  sh:path ex:name ;',
  '  sh:minCount 1 .',
  '',
].join('\n');

const BAD_DATA = '@prefix ex: <http://example.org/> .\nex:alice a ex:Person .\n';
const GOOD_DATA = '@prefix ex: <http://example.org/> .\nex:alice a ex:Person ; ex:name "Alice" .\n';

describe('validation routes', () => {
  it('serves the no-script validation form and links it from the studio', async () => {
    const server = await serve();
    const studio = await fetch(`${server.url}/studio`);
    expect(studio.status).toBe(200);
    expect(await studio.text()).toContain('<a href="/validate">SHACL validation</a>');

    const page = await fetch(`${server.url}/validate`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await page.text();
    expect(html).toContain('<title>Cortex playground — SHACL validation</title>');
    expect(html).toContain('<h1>SHACL validation</h1>');
    expect(html).toContain('<form method="post" action="/validate" enctype="multipart/form-data">');
    expect(html).toContain('<input type="file" name="shapes" required>');
    expect(html).toContain('<input type="file" name="data" required>');
    expect(html).toContain('<button type="submit">Validate</button>');
    expect(html).not.toContain('<script');
  });

  it('validates an uploaded shapes and data pair as the HTML report', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('shapes', new Blob([SHAPES_TTL], { type: 'text/turtle' }), 'shapes.ttl');
    form.set('data', new Blob([BAD_DATA], { type: 'text/turtle' }), 'data.ttl');
    const response = await fetch(`${server.url}/validate`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<h1>SHACL validation report</h1>');
    expect(html).toContain('<p class="pg-file">shapes: shapes.ttl · data: data.ttl</p>');
    expect(html).toContain('<figure class="pg-figure"><svg xmlns="http://www.w3.org/2000/svg"');
    expect(html).toContain('<h2>Results</h2><ol class="pg-results">');
    expect(html).toContain('<span class="pg-result-severity">Violation</span>');
    expect(html).toContain(
      '<span class="pg-result-component">sh:MinCountConstraintComponent</span>',
    );
    expect(html).toContain(
      '<div class="pg-result-focus">focus <code>http://example.org/alice</code></div>',
    );
    expect(html).toContain(
      '<div class="pg-result-path">path <code>http://example.org/name</code></div>',
    );
    expect(html).toContain('<h2>Focus census</h2><ul class="pg-census">');
    expect(html).not.toContain('<script');
  });

  it('reports a conforming pair and a refused pair through the same HTML route', async () => {
    const server = await serve();
    const good = new FormData();
    good.set('shapes', new Blob([SHAPES_TTL]), 'shapes.ttl');
    good.set('data', new Blob([GOOD_DATA]), 'data.ttl');
    const conforming = await fetch(`${server.url}/validate`, { method: 'POST', body: good });
    expect(conforming.status).toBe(200);
    const conformingHtml = await conforming.text();
    expect(conformingHtml).toContain(
      '<p class="pg-empty">The data graph conforms: no result was reported.</p>',
    );
    expect(conformingHtml).not.toContain('<h2>Results</h2>');

    const refused = await postRaw(
      `${server.url}/validate`,
      rawForm(rawPart('shapes', '', 'empty.ttl'), rawPart('data', GOOD_DATA, 'data.ttl')),
    );
    expect(refused.status).toBe(200);
    const refusedHtml = await refused.text();
    expect(refusedHtml).toContain('<p class="pg-empty">The validation did not run.</p>');
    expect(refusedHtml).toContain('<li class="pg-refusal">shapes: empty: ');
    expect(refusedHtml).not.toContain('<figure');
  });

  it('answers the JSON validation route and ignores unrelated form parts', async () => {
    const server = await serve();
    const ok = await postRaw(
      `${server.url}/api/validate`,
      rawForm(
        rawPart('note', 'x'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', BAD_DATA, 'data.ttl'),
      ),
    );
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      validation: {
        ok: boolean;
        shapesFileName: string;
        dataFileName: string;
        conforms: boolean;
        results: { focus: string; component: string }[];
        focusCensus: { shape: string; focus: number }[];
        ignored: string[];
      };
    };
    expect(payload.validation.ok).toBe(true);
    expect(payload.validation.shapesFileName).toBe('shapes.ttl');
    expect(payload.validation.dataFileName).toBe('data.ttl');
    expect(payload.validation.conforms).toBe(false);
    expect(payload.validation.results).toEqual([
      expect.objectContaining({
        focus: 'http://example.org/alice',
        component: 'sh:MinCountConstraintComponent',
      }),
    ]);
    expect(payload.validation.ignored).toEqual([]);
    expect(payload.validation.focusCensus).toHaveLength(1);
  });

  it('answers a non-multipart body and every malformed two-file form with 400', async () => {
    const server = await serve();
    const wrong = await fetch(`${server.url}/api/validate`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({
      error: 'multipart/form-data refused: content type is not multipart/form-data with a boundary',
    });

    const unnamedShapes = await postRaw(
      `${server.url}/api/validate`,
      rawForm(rawPart('shapes', SHAPES_TTL), rawPart('data', BAD_DATA, 'data.ttl')),
    );
    expect(unnamedShapes.status).toBe(400);
    expect(await unnamedShapes.json()).toEqual({
      error: 'the "shapes" field needs a filename',
    });

    const unnamedData = await postRaw(
      `${server.url}/api/validate`,
      rawForm(rawPart('shapes', SHAPES_TTL, 'shapes.ttl'), rawPart('data', BAD_DATA, '')),
    );
    expect(unnamedData.status).toBe(400);
    expect(await unnamedData.json()).toEqual({ error: 'the "data" field needs a filename' });

    const twice = await postRaw(
      `${server.url}/api/validate`,
      rawForm(
        rawPart('shapes', SHAPES_TTL, 'a.ttl'),
        rawPart('shapes', SHAPES_TTL, 'b.ttl'),
        rawPart('data', BAD_DATA, 'data.ttl'),
      ),
    );
    expect(twice.status).toBe(400);
    expect(await twice.json()).toEqual({
      error: 'the form carries more than one "shapes" part',
    });

    const noData = await postRaw(
      `${server.url}/api/validate`,
      rawForm(rawPart('shapes', SHAPES_TTL, 'shapes.ttl')),
    );
    expect(noData.status).toBe(400);
    expect(await noData.json()).toEqual({
      error: 'validation needs both a "shapes" file and a "data" file',
    });

    const noShapes = await postRaw(
      `${server.url}/api/validate`,
      rawForm(rawPart('data', BAD_DATA, 'data.ttl')),
    );
    expect(noShapes.status).toBe(400);
    expect(await noShapes.json()).toEqual({
      error: 'validation needs both a "shapes" file and a "data" file',
    });
  });

  it('downloads the report as a JSON attachment when the form asks for format=json', async () => {
    const server = await serve();
    const form = await fetch(`${server.url}/validate`);
    expect(await form.text()).toContain('<select name="format">');

    const response = await postRaw(
      `${server.url}/validate`,
      rawForm(
        rawPart('format', 'json'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', BAD_DATA, 'data.ttl'),
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="validation-report.json"',
    );
    const payload = (await response.json()) as {
      validation: { ok: boolean; tenant: string; conforms: boolean };
    };
    expect(payload.validation.ok).toBe(true);
    expect(payload.validation.tenant).toBe('portal');
    expect(payload.validation.conforms).toBe(false);
  });

  it('downloads the report as Turtle and JSON-LD and refuses one that cannot be produced', async () => {
    const server = await serve();
    const form = await fetch(`${server.url}/validate`);
    const formHtml = await form.text();
    expect(formHtml).toContain('<option value="turtle">Turtle report download</option>');
    expect(formHtml).toContain('<option value="jsonld">JSON-LD report download</option>');

    const turtle = await postRaw(
      `${server.url}/validate`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', BAD_DATA, 'data.ttl'),
      ),
    );
    expect(turtle.status).toBe(200);
    expect(turtle.headers.get('content-type')).toBe('text/turtle');
    expect(turtle.headers.get('content-disposition')).toBe(
      'attachment; filename="validation-report.ttl"',
    );
    expect(turtle.headers.get('x-cortex-export-format')).toBe('turtle');
    const turtleText = await turtle.text();
    expect(turtleText).toContain('sh:ValidationReport');
    expect(turtleText).toContain('sh:conforms false');

    const jsonld = await postRaw(
      `${server.url}/validate`,
      rawForm(
        rawPart('format', 'jsonld'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', GOOD_DATA, 'data.ttl'),
      ),
    );
    expect(jsonld.status).toBe(200);
    expect(jsonld.headers.get('content-type')).toBe('application/ld+json');
    expect(jsonld.headers.get('content-disposition')).toBe(
      'attachment; filename="validation-report.jsonld"',
    );
    const jsonldText = await jsonld.text();
    expect(Array.isArray(JSON.parse(jsonldText) as unknown)).toBe(true);
    expect(jsonldText).toContain('http://www.w3.org/ns/shacl#conforms');

    const refused = await postRaw(
      `${server.url}/validate`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('shapes', '', 'empty.ttl'),
        rawPart('data', GOOD_DATA, 'data.ttl'),
      ),
    );
    expect(refused.status).toBe(422);
    const failure = (await refused.json()) as { error: string };
    expect(failure.error).toContain('validation report refused: shapes: empty');
  });
});

describe('batch validation routes', () => {
  it('serves the no-script batch validation form and links it from the studio', async () => {
    const server = await serve();
    const studio = await (await fetch(`${server.url}/studio`)).text();
    expect(studio).toContain('<a href="/batch-validate">Batch validation</a>');

    const page = await fetch(`${server.url}/batch-validate`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await page.text();
    expect(html).toContain('<title>Cortex playground — batch validation</title>');
    expect(html).toContain(
      '<form method="post" action="/batch-validate" enctype="multipart/form-data">',
    );
    expect(html).toContain('<input type="file" name="shapes" required>');
    expect(html).toContain('<input type="file" name="data" multiple required>');
    expect(html).not.toContain('<script');
  });

  it('validates many data graphs against one shapes graph through the HTML route', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/batch-validate`,
      rawForm(
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('note', 'ignored'),
        rawPart('data', BAD_DATA, 'bad.ttl'),
        rawPart('data', GOOD_DATA, 'good.ttl'),
        rawPart('data', 'a,b\n1,2\n', 'table.csv'),
      ),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>Batch validation</h1>');
    expect(html).toContain('shapes: shapes.ttl · 2 shape(s) against 3 data file(s)');
    expect(html).toContain('bad.ttl');
    expect(html).toContain('<span class="pg-badge">1 result(s)</span>');
    expect(html).toContain('<summary>results</summary>');
    expect(html).toContain(
      '<span class="pg-result-component">sh:MinCountConstraintComponent</span>',
    );
    expect(html).toContain('<span class="pg-badge">conforms</span>');
    expect(html).toContain('table.csv');
    expect(html).toContain('<span class="pg-badge">refused</span>');
    expect(html).not.toContain('>ignored<');
    expect(html).not.toContain('<script');
  });

  it('answers the JSON batch validation route with the per-file verdicts and totals', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/api/batch-validate`,
      rawForm(
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', BAD_DATA, 'bad.ttl'),
        rawPart('data', GOOD_DATA, 'good.ttl'),
      ),
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      batchValidation: {
        ok: boolean;
        tenant: string;
        shapesFileName: string;
        shapesFormat: string;
        shapeCount: number;
        ignored: string[];
        conformed: number;
        refused: number;
        results: number;
        files: { ok: boolean; dataFileName: string; conforms?: boolean }[];
      };
    };
    expect(payload.batchValidation).toMatchObject({
      ok: true,
      tenant: 'portal',
      shapesFileName: 'shapes.ttl',
      shapesFormat: 'turtle',
      shapeCount: 2,
      ignored: [],
      conformed: 1,
      refused: 0,
      results: 1,
    });
    expect(payload.batchValidation.files.map((file) => [file.dataFileName, file.conforms])).toEqual(
      [
        ['bad.ttl', false],
        ['good.ttl', true],
      ],
    );
  });

  it('prints the refusal page when the shapes upload fails the whole batch', async () => {
    const server = await serve();
    const page = await postRaw(
      `${server.url}/batch-validate`,
      rawForm(
        rawPart('shapes', 'a,b\n1,2\n', 'shapes.csv'),
        rawPart('data', GOOD_DATA, 'good.ttl'),
      ),
    );
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('The batch validation did not run.');
    expect(html).toContain('shapes: shapes.csv');
    expect(html).toContain('shapes: no-detector');
    expect(html).not.toContain('<ol class="pg-batch">');

    const api = await postRaw(
      `${server.url}/api/batch-validate`,
      rawForm(
        rawPart('shapes', 'a,b\n1,2\n', 'shapes.csv'),
        rawPart('data', GOOD_DATA, 'good.ttl'),
      ),
    );
    expect(api.status).toBe(200);
    const payload = (await api.json()) as { batchValidation: { ok: boolean } };
    expect(payload.batchValidation.ok).toBe(false);
  });

  it('names each refusal of the batch validation route by name', async () => {
    const server = await serve();

    const plain = await fetch(`${server.url}/api/batch-validate`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: SHAPES_TTL,
    });
    expect(plain.status).toBe(400);
    expect(((await plain.json()) as { error: string }).error).toMatch(
      /^multipart\/form-data refused: /,
    );

    const noShapesName = await postRaw(
      `${server.url}/batch-validate`,
      rawForm(rawPart('shapes', SHAPES_TTL), rawPart('data', GOOD_DATA, 'good.ttl')),
    );
    expect(noShapesName.status).toBe(400);
    expect(await noShapesName.json()).toEqual({
      error: 'the "shapes" field needs a filename',
    });

    const noDataName = await postRaw(
      `${server.url}/batch-validate`,
      rawForm(rawPart('shapes', SHAPES_TTL, 'shapes.ttl'), rawPart('data', GOOD_DATA)),
    );
    expect(noDataName.status).toBe(400);
    expect(await noDataName.json()).toEqual({ error: 'the "data" field needs a filename' });

    const twoShapes = await postRaw(
      `${server.url}/api/batch-validate`,
      rawForm(
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('shapes', SHAPES_TTL, 'again.ttl'),
        rawPart('data', GOOD_DATA, 'good.ttl'),
      ),
    );
    expect(twoShapes.status).toBe(400);
    expect(await twoShapes.json()).toEqual({
      error: 'the form carries more than one "shapes" part',
    });

    const noShapes = await postRaw(
      `${server.url}/api/batch-validate`,
      rawForm(rawPart('data', GOOD_DATA, 'good.ttl')),
    );
    expect(noShapes.status).toBe(400);
    expect(await noShapes.json()).toEqual({ error: 'batch validation needs a "shapes" file' });

    const noData = await postRaw(
      `${server.url}/api/batch-validate`,
      rawForm(rawPart('shapes', SHAPES_TTL, 'shapes.ttl')),
    );
    expect(noData.status).toBe(400);
    expect(await noData.json()).toEqual({
      error: 'batch validation needs at least one "data" file',
    });

    const many = Array.from({ length: MAX_BATCH_FILES + 1 }, (_unused, index) =>
      rawPart('data', GOOD_DATA, `d${String(index)}.ttl`),
    );
    const past = await postRaw(
      `${server.url}/api/batch-validate`,
      rawForm(rawPart('shapes', SHAPES_TTL, 'shapes.ttl'), ...many),
    );
    expect(past.status).toBe(400);
    expect(await past.json()).toEqual({
      error: `batch validation carries more than ${String(MAX_BATCH_FILES)} data files`,
    });
  });
});

describe('batch validation merged report', () => {
  it('offers the output choice on the form and downloads one merged report as Turtle or JSON-LD', async () => {
    const server = await serve();
    const form = await (await fetch(`${server.url}/batch-validate`)).text();
    expect(form).toContain('<select name="format">');
    expect(form).toContain('<option value="turtle">Download one merged report (Turtle)</option>');
    expect(form).toContain('<option value="jsonld">Download one merged report (JSON-LD)</option>');
    expect(form).toContain('<option value="json">Download the reading (JSON)</option>');

    const turtle = await postRaw(
      `${server.url}/batch-validate`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', BAD_DATA, 'bad.ttl'),
        rawPart('data', GOOD_DATA, 'good.ttl'),
        rawPart('data', 'a,b\n1,2\n', 'table.csv'),
      ),
    );
    expect(turtle.status).toBe(200);
    expect(turtle.headers.get('content-type')).toBe('text/turtle');
    expect(turtle.headers.get('content-disposition')).toBe(
      'attachment; filename="batch-validation-report.ttl"',
    );
    expect(turtle.headers.get('x-cortex-export-format')).toBe('turtle');
    const turtleText = await turtle.text();
    expect(turtleText).toContain('sh:ValidationReport');
    expect(turtleText).toContain('sh:conforms false');
    expect(turtleText).toContain('cortex:dataFile "bad.ttl"');
    expect(turtleText).not.toContain('table.csv');

    const jsonld = await postRaw(
      `${server.url}/batch-validate`,
      rawForm(
        rawPart('format', 'jsonld'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', GOOD_DATA, 'good.ttl'),
      ),
    );
    expect(jsonld.status).toBe(200);
    expect(jsonld.headers.get('content-type')).toBe('application/ld+json');
    expect(jsonld.headers.get('content-disposition')).toBe(
      'attachment; filename="batch-validation-report.jsonld"',
    );
    const jsonldText = await jsonld.text();
    expect(jsonldText).toContain('http://www.w3.org/ns/shacl#ValidationReport');
    expect(jsonldText).toContain('http://www.w3.org/ns/shacl#conforms');
  });

  it('downloads the batch reading as JSON and refuses an unknown format by name', async () => {
    const server = await serve();
    const json = await postRaw(
      `${server.url}/batch-validate`,
      rawForm(
        rawPart('format', 'json'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', GOOD_DATA, 'good.ttl'),
      ),
    );
    expect(json.status).toBe(200);
    expect(json.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(json.headers.get('content-disposition')).toBe(
      'attachment; filename="batch-validation.json"',
    );
    const payload = (await json.json()) as { batchValidation: { ok: boolean } };
    expect(payload.batchValidation.ok).toBe(true);

    const bad = await postRaw(
      `${server.url}/batch-validate`,
      rawForm(
        rawPart('format', 'xml'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', GOOD_DATA, 'good.ttl'),
      ),
    );
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({
      error: 'format must be "json", "turtle", "jsonld" or "zip"',
    });
  });

  it('downloads the merged reports and reading as one stored ZIP archive', async () => {
    const server = await serve();
    const zipped = await postRaw(
      `${server.url}/batch-validate`,
      rawForm(
        rawPart('format', 'zip'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', GOOD_DATA, 'good.ttl'),
        rawPart('data', BAD_DATA, 'bad.ttl'),
      ),
    );
    expect(zipped.status).toBe(200);
    expect(zipped.headers.get('content-type')).toBe('application/zip');
    expect(zipped.headers.get('content-disposition')).toBe(
      'attachment; filename="batch-validation-report.zip"',
    );
    const bytes = new Uint8Array(await zipped.arrayBuffer());
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('PK\u0003\u0004');
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('batch-validation-report.ttl');
    expect(text).toContain('batch-validation-report.jsonld');
    expect(text).toContain('batch-validation.json');

    const refused = await postRaw(
      `${server.url}/batch-validate`,
      rawForm(
        rawPart('format', 'zip'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', 'a,b\n1,2\n', 'table.csv'),
      ),
    );
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({
      error: 'batch validation archive refused: no data file was validated',
    });
  });

  it('answers 422 when the shapes graph is refused or no data file was validated', async () => {
    const server = await serve();
    const shapesRefused = await postRaw(
      `${server.url}/batch-validate`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('shapes', 'a,b\n1,2\n', 'shapes.csv'),
        rawPart('data', GOOD_DATA, 'good.ttl'),
      ),
    );
    expect(shapesRefused.status).toBe(422);
    const refusal = (await shapesRefused.json()) as { error: string };
    expect(refusal.error).toContain('batch validation report refused: shapes: no-detector');

    const nothingValidated = await postRaw(
      `${server.url}/batch-validate`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('shapes', SHAPES_TTL, 'shapes.ttl'),
        rawPart('data', 'a,b\n1,2\n', 'table.csv'),
      ),
    );
    expect(nothingValidated.status).toBe(422);
    expect(await nothingValidated.json()).toEqual({
      error: 'batch validation report refused: no data file was validated',
    });
  });
});
