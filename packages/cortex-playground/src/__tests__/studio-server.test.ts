/**
 * The studio routes over a real socket: the page, a multipart upload read as HTML, a multipart
 * conversion answered with the artifact's headers, negotiated and explicit format selection, and
 * every 400/422 path.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { negotiate } from '@agentix-e/cortex-io';
import { afterEach, describe, expect, it } from 'vitest';

import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'studio-test-key';
const TURTLE = '@prefix ex: <http://x/> .\nex:s ex:p "o" .\n';
const BOUNDARY = 'studio-boundary';

function tile(): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'write value gate',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: true, d4: true },
    site: 'packages/cortex-core/src/value/value.ts',
  };
}

const roots: string[] = [];
const servers: RunningPlayground[] = [];

async function serve(): Promise<RunningPlayground> {
  const root = mkdtempSync(join(tmpdir(), 'cortex-studio-'));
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

describe('studio routes', () => {
  it('serves the no-script studio page at GET /studio', async () => {
    const server = await serve();
    const response = await fetch(`${server.url}/studio`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('action="/upload"');
    expect(html).toContain('action="/convert"');
    expect(html).toContain('enctype="multipart/form-data"');
    expect(html).toContain('<h2>Input formats</h2>');
    expect(html).toContain('<li>rdfa</li>');
    expect(html).toContain('<li>owl-functional</li>');
    expect(html).toContain('<li>owl-xml</li>');
    expect(html).toContain('<li>codegraph</li>');
    expect(html).toContain('<li>agent-trace</li>');
    expect(html).toContain('<li>shacl</li>');
    expect(html).toContain('<li>skos</li>');
    expect(html).toContain('<li>obo-graphs</li>');
    expect(html).not.toContain('<script');
  });

  it('reads a multipart upload and answers with the extraction page', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([TURTLE], { type: 'text/turtle' }), 'data.ttl');
    const response = await fetch(`${server.url}/upload`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('Extraction');
    expect(html).toContain('data.ttl');
    expect(html).toContain('turtle');
  });

  it('renders a refused upload as the extraction page with its refusals', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/upload`,
      rawForm(rawPart('file', '', 'empty.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('empty.ttl');
    expect(html).toContain('refused');
  });

  it('answers a non-multipart, file-less or over-filed upload with 400', async () => {
    const server = await serve();
    const wrong = await fetch(`${server.url}/upload`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({
      error: 'multipart/form-data refused: content type is not multipart/form-data with a boundary',
    });
    const noFile = await postRaw(`${server.url}/upload`, rawForm(rawPart('format', 'turtle')));
    expect(noFile.status).toBe(400);
    expect(await noFile.json()).toEqual({ error: 'the form needs a "file" field' });
    const twice = await postRaw(
      `${server.url}/upload`,
      rawForm(rawPart('file', TURTLE, 'a.ttl'), rawPart('file', TURTLE, 'b.ttl')),
    );
    expect(twice.status).toBe(400);
    expect(await twice.json()).toEqual({ error: 'the form carries more than one file field' });
    const unnamed = await postRaw(`${server.url}/upload`, rawForm(rawPart('file', TURTLE, '')));
    expect(unnamed.status).toBe(400);
    expect(await unnamed.json()).toEqual({ error: 'the "file" field needs a filename' });
  });

  it('converts a multipart upload in the chosen format and variant', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([TURTLE], { type: 'text/turtle' }), 'data.ttl');
    form.set('format', 'turtle');
    form.set('variant', 'full');
    const response = await fetch(`${server.url}/convert`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/turtle');
    expect(response.headers.get('content-disposition')).toBe('inline; filename="converted.ttl"');
    expect(response.headers.get('x-cortex-export-format')).toBe('turtle');
    expect(response.headers.get('x-cortex-export-variant')).toBe('full');
    expect(response.headers.get('x-cortex-export-source')).toBe('turtle');
    const text = await response.text();
    expect(text).not.toContain('@prefix');
    expect(text).toContain('<http://x/s> <http://x/p> "o" .');
  });

  it('negotiates from Accept when the format field is absent, and defaults when it is empty', async () => {
    const server = await serve();
    const negotiatedForm = new FormData();
    negotiatedForm.set('file', new Blob([TURTLE]), 'data.ttl');
    const negotiated = await fetch(`${server.url}/convert`, {
      method: 'POST',
      headers: { accept: 'application/rdf+xml' },
      body: negotiatedForm,
    });
    expect(negotiated.status).toBe(200);
    expect(negotiated.headers.get('x-cortex-export-format')).toBe('rdfxml');
    expect(await negotiated.text()).toContain('<rdf:RDF');

    const autoForm = new FormData();
    autoForm.set('file', new Blob([TURTLE]), 'data.ttl');
    autoForm.set('format', '');
    autoForm.set('variant', '');
    const auto = await fetch(`${server.url}/convert`, { method: 'POST', body: autoForm });
    expect(auto.status).toBe(200);
    expect(auto.headers.get('x-cortex-export-format')).toBe(
      negotiate('*/*', { kind: 'graph' })?.format,
    );
    expect(auto.headers.get('x-cortex-export-source')).toBe('turtle');
  });

  it('negotiates when no Accept header and no format field reach the route', async () => {
    const server = await serve();
    const body = rawForm(rawPart('file', TURTLE, 'data.ttl'));
    const response = await new Promise<{ status: number; format: string; text: string }>(
      (resolve, reject) => {
        const req = request(
          `${server.url}/convert`,
          {
            method: 'POST',
            headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
          },
          (res) => {
            let text = '';
            res.on('data', (chunk) => (text += chunk));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                format: String(res.headers['x-cortex-export-format']),
                text,
              }),
            );
          },
        );
        req.on('error', reject);
        req.end(body);
      },
    );
    expect(response.status).toBe(200);
    expect(response.format).toBe(negotiate('*/*', { kind: 'graph' })?.format);
    expect(response.text).toContain('<http://x/s>');
  });

  it('answers a refused conversion, unknown format, wrong kind or bad variant with 422 HTML', async () => {
    const server = await serve();
    const page = async (response: Response, ...expected: string[]): Promise<void> => {
      expect(response.status).toBe(422);
      expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
      const html = await response.text();
      expect(html).toContain('Conversion refused');
      for (const text of expected) expect(html).toContain(text);
    };

    const empty = await postRaw(`${server.url}/convert`, rawForm(rawPart('file', '', 'empty.ttl')));
    await page(empty, 'convert refused:', 'empty');

    const unknown = await postRaw(
      `${server.url}/convert`,
      rawForm(rawPart('file', TURTLE, 'data.ttl'), rawPart('format', 'nope')),
    );
    await page(unknown, 'format &quot;nope&quot; is not exported by cortex-io');

    const mismatch = await postRaw(
      `${server.url}/convert`,
      rawForm(rawPart('file', 'name,age\nAlice,30\n', 'people.csv'), rawPart('format', 'turtle')),
    );
    await page(
      mismatch,
      'needs the &quot;graph&quot; input kind',
      'converted to &quot;table&quot;',
    );

    const variant = await postRaw(
      `${server.url}/convert`,
      rawForm(
        rawPart('file', TURTLE, 'data.ttl'),
        rawPart('format', 'turtle'),
        rawPart('variant', 'nope'),
      ),
    );
    await page(variant, 'format &quot;turtle&quot; has no variant &quot;nope&quot;', 'known:');

    const unacceptable = await fetch(`${server.url}/convert`, {
      method: 'POST',
      headers: { accept: 'application/nothing+json' },
      body: (() => {
        const form = new FormData();
        form.set('file', new Blob([TURTLE]), 'data.ttl');
        return form;
      })(),
    });
    await page(unacceptable, 'no export format matches the Accept header');
  });
});

const SKOS_TURTLE = [
  '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .',
  '@prefix ex: <http://example.org/> .',
  'ex:scheme a skos:ConceptScheme ; skos:hasTopConcept ex:c1 .',
  'ex:c1 a skos:Concept ; skos:prefLabel "One"@en ; skos:inScheme ex:scheme .',
  '',
].join('\n');

const SHACL_TURTLE = [
  '@prefix sh: <http://www.w3.org/ns/shacl#> .',
  '@prefix ex: <http://example.org/> .',
  'ex:PersonShape a sh:NodeShape ; sh:targetClass ex:Person ; sh:property ex:NameShape .',
  'ex:NameShape a sh:PropertyShape ; sh:path ex:name ; sh:minCount 1 .',
  '',
].join('\n');

const OKF_DOCUMENT = [
  '---',
  'type: Metric',
  'title: "Monthly recurring revenue"',
  'tags: [finance, revenue]',
  'generated: { by: tool:gen, at: 2026-06-30T00:00:00Z }',
  'verified:',
  '  - { by: human:jsmith@acme, at: 2026-07-01T00:00:00Z }',
  'sources:',
  '  - resource: /tables/orders.md',
  '    id: orders',
  '---',
  '',
  '# Definition',
  '',
  'See [the policy](/policies/revenue.md).',
  '',
].join('\n');

describe('vocabulary and shapes routes', () => {
  it('serves the no-script vocabulary form at GET /vocabulary', async () => {
    const server = await serve();
    const response = await fetch(`${server.url}/vocabulary`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('action="/vocabulary"');
    expect(html).toContain('<input type="file" name="file" required>');
    expect(html).not.toContain('<script');
  });

  it('reads a multipart SKOS upload as the vocabulary page', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([SKOS_TURTLE], { type: 'text/turtle' }), 'scheme.ttl');
    const response = await fetch(`${server.url}/vocabulary`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<h1>SKOS vocabulary</h1>');
    expect(html).toContain('<p class="pg-file">scheme.ttl</p>');
    expect(html).toContain('<code>http://example.org/scheme</code>');
    expect(html).toContain('<code>http://example.org/c1</code>');
    expect(html).toContain('One@en');
  });

  it('refuses a vocabulary upload without a file and reports a non-SKOS upload as empty', async () => {
    const server = await serve();
    const missing = await postRaw(`${server.url}/vocabulary`, rawForm(rawPart('note', 'x')));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe(
      'the form needs a "file" field',
    );

    const form = new FormData();
    form.set('file', new Blob([TURTLE]), 'plain.ttl');
    const plain = await fetch(`${server.url}/vocabulary`, { method: 'POST', body: form });
    expect(plain.status).toBe(200);
    const html = await plain.text();
    expect(html).toContain('No SKOS scheme, collection or concept was found.');
  });

  it('serves the no-script shapes form and reads a multipart SHACL upload', async () => {
    const server = await serve();
    const page = await fetch(`${server.url}/shapes`);
    expect(page.status).toBe(200);
    const formHtml = await page.text();
    expect(formHtml).toContain('action="/shapes"');
    expect(formHtml).not.toContain('<script');

    const form = new FormData();
    form.set('file', new Blob([SHACL_TURTLE]), 'shapes.ttl');
    const response = await fetch(`${server.url}/shapes`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>SHACL shapes</h1>');
    expect(html).toContain('<p class="pg-file">shapes.ttl</p>');
    expect(html).toContain('<code>http://example.org/PersonShape</code>');
    expect(html).toContain(
      '<span class="pg-param"><span class="pg-param-name">path</span>: http://example.org/name</span>',
    );

    const missing = await postRaw(`${server.url}/shapes`, rawForm(rawPart('note', 'x')));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe(
      'the form needs a "file" field',
    );
  });

  it('answers the JSON vocabulary route for bytes and refuses a blank name', async () => {
    const server = await serve();
    const ok = await fetch(
      `${server.url}/api/vocabulary?name=${encodeURIComponent('scheme.ttl')}`,
      {
        method: 'POST',
        body: SKOS_TURTLE,
      },
    );
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      vocabulary: {
        ok: boolean;
        fileName: string;
        formatId: string;
        schemes: { iri: string; conceptCount: number }[];
      };
    };
    expect(payload.vocabulary.ok).toBe(true);
    expect(payload.vocabulary.fileName).toBe('scheme.ttl');
    expect(payload.vocabulary.formatId).toBe('skos');
    expect(payload.vocabulary.schemes).toEqual([
      expect.objectContaining({ iri: 'http://example.org/scheme', conceptCount: 1 }),
    ]);

    const refused = await fetch(`${server.url}/api/vocabulary?name=empty.ttl`, {
      method: 'POST',
      body: '',
    });
    expect(refused.status).toBe(200);
    const refusedPayload = (await refused.json()) as {
      vocabulary: { ok: boolean; refusals: { reason: string }[] };
    };
    expect(refusedPayload.vocabulary.ok).toBe(false);
    expect(refusedPayload.vocabulary.refusals.length).toBeGreaterThan(0);

    for (const query of ['', '?name=', '?name=%20']) {
      const bad = await fetch(`${server.url}/api/vocabulary${query}`, {
        method: 'POST',
        body: 'x',
      });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(
        'vocabulary needs a non-blank name query parameter',
      );
    }
  });

  it('answers the JSON shapes route for bytes and refuses a blank name', async () => {
    const server = await serve();
    const ok = await fetch(`${server.url}/api/shapes?name=${encodeURIComponent('shapes.ttl')}`, {
      method: 'POST',
      body: SHACL_TURTLE,
    });
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      shapes: {
        ok: boolean;
        fileName: string;
        formatId: string;
        shapes: { id: string; kind: string }[];
      };
    };
    expect(payload.shapes.ok).toBe(true);
    expect(payload.shapes.fileName).toBe('shapes.ttl');
    expect(payload.shapes.formatId).toBe('shacl');
    expect(payload.shapes.shapes.map((shape) => [shape.id, shape.kind])).toEqual([
      ['http://example.org/NameShape', 'property'],
      ['http://example.org/PersonShape', 'node'],
    ]);

    for (const query of ['', '?name=%20']) {
      const bad = await fetch(`${server.url}/api/shapes${query}`, { method: 'POST', body: 'x' });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(
        'shapes needs a non-blank name query parameter',
      );
    }
  });
});

describe('okf routes', () => {
  it('serves the no-script OKF form and reads a multipart upload', async () => {
    const server = await serve();
    const page = await fetch(`${server.url}/okf`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const formHtml = await page.text();
    expect(formHtml).toContain('action="/okf"');
    expect(formHtml).toContain('<input type="file" name="file" required>');
    expect(formHtml).not.toContain('<script');

    const form = new FormData();
    form.set('file', new Blob([OKF_DOCUMENT], { type: 'text/markdown' }), 'mrr.md');
    const response = await fetch(`${server.url}/okf`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<h1>OKF concept</h1>');
    expect(html).toContain('<p class="pg-file">mrr.md</p>');
    expect(html).toContain('<h2 class="pg-okf-title">Monthly recurring revenue</h2>');
    expect(html).toContain('<code>Metric</code>');
    expect(html).toContain('<span class="pg-kind">human-reviewed</span>');
    expect(html).toContain('<code>/tables/orders.md</code>');
  });

  it('shows the empty state for a plain Markdown upload and refuses a missing file', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([TURTLE]), 'plain.ttl');
    const plain = await fetch(`${server.url}/okf`, { method: 'POST', body: form });
    expect(plain.status).toBe(200);
    const html = await plain.text();
    expect(html).toContain('No OKF concept was decoded.');

    const missing = await postRaw(`${server.url}/okf`, rawForm(rawPart('note', 'x')));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe(
      'the form needs a "file" field',
    );
  });

  it('answers the JSON okf route for bytes and refuses a blank name', async () => {
    const server = await serve();
    const ok = await fetch(`${server.url}/api/okf?name=${encodeURIComponent('mrr.md')}`, {
      method: 'POST',
      body: OKF_DOCUMENT,
    });
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      okf: {
        ok: boolean;
        fileName: string;
        formatId: string;
        concept?: { type: string; trustTier: string };
        sources: { index: string; resource: string }[];
        sections: { heading?: string; level?: number; links: string[] }[];
      };
    };
    expect(payload.okf.ok).toBe(true);
    expect(payload.okf.fileName).toBe('mrr.md');
    expect(payload.okf.formatId).toBe('okf');
    expect(payload.okf.concept?.type).toBe('Metric');
    expect(payload.okf.concept?.trustTier).toBe('human-reviewed');
    expect(payload.okf.sources).toEqual([
      { index: '1', resource: '/tables/orders.md', id: 'orders' },
    ]);
    expect(payload.okf.sections).toEqual([
      { heading: 'Definition', level: 1, links: ['/policies/revenue.md'] },
    ]);

    const refused = await fetch(`${server.url}/api/okf?name=empty.md`, {
      method: 'POST',
      body: '',
    });
    expect(refused.status).toBe(200);
    const refusedPayload = (await refused.json()) as {
      okf: { ok: boolean; refusals: { reason: string }[] };
    };
    expect(refusedPayload.okf.ok).toBe(false);
    expect(refusedPayload.okf.refusals.length).toBeGreaterThan(0);

    for (const query of ['', '?name=', '?name=%20']) {
      const bad = await fetch(`${server.url}/api/okf${query}`, {
        method: 'POST',
        body: 'x',
      });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(
        'okf needs a non-blank name query parameter',
      );
    }
  });
});

const RIF_DOC = [
  'Document(',
  '  Prefix(ex <http://example.org/#>)',
  '  Group(',
  '    Forall ?x (ex:ok(?x) :- ex:q(?x))',
  '  )',
  ')',
].join('\n');

describe('rif routes', () => {
  it('serves the no-script RIF form and reads a multipart upload', async () => {
    const server = await serve();
    const page = await fetch(`${server.url}/rif`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const formHtml = await page.text();
    expect(formHtml).toContain('action="/rif"');
    expect(formHtml).toContain('<input type="file" name="file" required>');
    expect(formHtml).not.toContain('<script');

    const form = new FormData();
    form.set('file', new Blob([RIF_DOC], { type: 'text/plain' }), 'rules.rifps');
    const response = await fetch(`${server.url}/rif`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<h1>RIF rules</h1>');
    expect(html).toContain('<p class="pg-file">rules.rifps</p>');
    expect(html).toContain('<h3>Rule 1 <span class="pg-kind">forall ?x</span></h3>');
    expect(html).toContain('<code>&lt;http://example.org/#ok&gt;(?x)</code>');
    expect(html).toContain('<td><code>ex</code></td>');
  });

  it('shows the empty state for a non-RIF upload and refuses a missing file', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([TURTLE], { type: 'text/turtle' }), 'plain.ttl');
    const plain = await fetch(`${server.url}/rif`, { method: 'POST', body: form });
    expect(plain.status).toBe(200);
    const html = await plain.text();
    expect(html).toContain('No RIF sentence was decoded.');

    const missing = await postRaw(`${server.url}/rif`, rawForm(rawPart('note', 'x')));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe(
      'the form needs a "file" field',
    );
  });

  it('answers the JSON rif route for bytes and refuses a blank name', async () => {
    const server = await serve();
    const ok = await fetch(`${server.url}/api/rif?name=${encodeURIComponent('rules.rifps')}`, {
      method: 'POST',
      body: RIF_DOC,
    });
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      rif: {
        ok: boolean;
        fileName: string;
        formatId: string;
        syntax?: string;
        prefixes: { name: string; iri: string }[];
        imports: { location: string; profile?: string }[];
        sentences: { index: string; element: string; quantifier: string; variables: string[] }[];
      };
    };
    expect(payload.rif.ok).toBe(true);
    expect(payload.rif.fileName).toBe('rules.rifps');
    expect(payload.rif.formatId).toBe('rif');
    expect(payload.rif.syntax).toBe('presentation');
    expect(payload.rif.prefixes).toEqual([{ name: 'ex', iri: 'http://example.org/#' }]);
    expect(payload.rif.imports).toEqual([]);
    expect(payload.rif.sentences).toEqual([
      {
        index: '1',
        element: 'rule',
        quantifier: 'forall',
        variables: ['x'],
        head: expect.anything(),
        body: expect.anything(),
      },
    ]);

    const refused = await fetch(`${server.url}/api/rif?name=bad.rifps`, {
      method: 'POST',
      body: 'Document(Group(',
    });
    expect(refused.status).toBe(200);
    const refusedPayload = (await refused.json()) as {
      rif: { ok: boolean; refusals: { reason: string }[] };
    };
    expect(refusedPayload.rif.ok).toBe(false);
    expect(refusedPayload.rif.refusals[0]?.reason).toBe('decode-failed');

    for (const query of ['', '?name=', '?name=%20']) {
      const bad = await fetch(`${server.url}/api/rif${query}`, {
        method: 'POST',
        body: 'x',
      });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(
        'rif needs a non-blank name query parameter',
      );
    }
  });
});

const SWRL_DOC = '<urn:Person>(?x) ^ <urn:hasParent>(?x, ?y) -> <urn:Child>(?x)';

describe('swrl routes', () => {
  it('serves the no-script SWRL form and reads a multipart upload', async () => {
    const server = await serve();
    const page = await fetch(`${server.url}/swrl`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const formHtml = await page.text();
    expect(formHtml).toContain('action="/swrl"');
    expect(formHtml).toContain('<input type="file" name="file" required>');
    expect(formHtml).not.toContain('<script');

    const form = new FormData();
    form.set('file', new Blob([SWRL_DOC], { type: 'text/plain' }), 'rules.swrl');
    const response = await fetch(`${server.url}/swrl`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<h1>SWRL rules</h1>');
    expect(html).toContain('<p class="pg-file">rules.swrl</p>');
    expect(html).toContain(
      '<h3 class="pg-swrl-title">Rule 1 <span class="pg-kind">?x ?y</span></h3>',
    );
    expect(html).toContain('<dt>head</dt><dd><code>&lt;urn:Child&gt;(?x)</code></dd>');
    expect(html).toContain(
      '<dt>body</dt><dd><code>&lt;urn:Person&gt;(?x) ∧ &lt;urn:hasParent&gt;(?x, ?y)</code></dd>',
    );
  });

  it('shows the empty state for a non-SWRL upload and refuses a missing file', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([TURTLE], { type: 'text/turtle' }), 'plain.ttl');
    const plain = await fetch(`${server.url}/swrl`, { method: 'POST', body: form });
    expect(plain.status).toBe(200);
    const html = await plain.text();
    expect(html).toContain('No SWRL rule was decoded.');

    const missing = await postRaw(`${server.url}/swrl`, rawForm(rawPart('note', 'x')));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe(
      'the form needs a "file" field',
    );
  });

  it('answers the JSON swrl route for bytes and refuses a blank name', async () => {
    const server = await serve();
    const ok = await fetch(`${server.url}/api/swrl?name=${encodeURIComponent('rules.swrl')}`, {
      method: 'POST',
      body: SWRL_DOC,
    });
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      swrl: {
        ok: boolean;
        fileName: string;
        formatId: string;
        syntax?: string;
        rules: { index: string; element: string; variables: string[] }[];
      };
    };
    expect(payload.swrl.ok).toBe(true);
    expect(payload.swrl.fileName).toBe('rules.swrl');
    expect(payload.swrl.formatId).toBe('swrl');
    expect(payload.swrl.syntax).toBe('presentation');
    expect(payload.swrl.rules).toEqual([
      {
        index: '1',
        element: 'rule',
        syntax: 'presentation',
        variables: ['x', 'y'],
        head: [{ a: 'class', c: 'urn:Child', x: { t: 'v', n: 'x' } }],
        body: [
          { a: 'class', c: 'urn:Person', x: { t: 'v', n: 'x' } },
          {
            a: 'object',
            p: 'urn:hasParent',
            x: { t: 'v', n: 'x' },
            y: { t: 'v', n: 'y' },
          },
        ],
      },
    ]);

    const refused = await fetch(`${server.url}/api/swrl?name=bad.swrl`, {
      method: 'POST',
      body: '<urn:C>(?x -> <urn:D>(?x)',
    });
    expect(refused.status).toBe(200);
    const refusedPayload = (await refused.json()) as {
      swrl: { ok: boolean; refusals: { reason: string }[] };
    };
    expect(refusedPayload.swrl.ok).toBe(false);
    expect(refusedPayload.swrl.refusals[0]?.reason).toBe('decode-failed');

    for (const query of ['', '?name=', '?name=%20']) {
      const bad = await fetch(`${server.url}/api/swrl${query}`, {
        method: 'POST',
        body: 'x',
      });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(
        'swrl needs a non-blank name query parameter',
      );
    }
  });
});

const XTM_NS = 'http://www.topicmaps.org/xtm/';
const XTM_DOC =
  `<topicMap xmlns="${XTM_NS}" version="2.1">` +
  '<topic id="t"><name><value>Alpha</value></name></topic>' +
  '<association><type><topicRef href="#at"/></type>' +
  '<role><type><topicRef href="#rt"/></type><topicRef href="#t"/></role>' +
  '</association></topicMap>';

describe('xtm routes', () => {
  it('serves the no-script XTM form and reads a multipart upload', async () => {
    const server = await serve();
    const page = await fetch(`${server.url}/xtm`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const formHtml = await page.text();
    expect(formHtml).toContain('action="/xtm"');
    expect(formHtml).toContain('<input type="file" name="file" required>');
    expect(formHtml).not.toContain('<script');

    const form = new FormData();
    form.set('file', new Blob([XTM_DOC], { type: 'text/xml' }), 'map.xtm');
    const response = await fetch(`${server.url}/xtm`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<h1>XTM topic map</h1>');
    expect(html).toContain('<p class="pg-file">map.xtm</p>');
    expect(html).toContain(
      '<h3 class="pg-xtm-title">Topic 1 <span class="pg-kind">id t</span></h3>',
    );
    expect(html).toContain('&quot;Alpha&quot;');
    expect(html).toContain('<h3 class="pg-xtm-title">Association 1</h3>');
    expect(html).toContain('<li>&lt;#rt&gt; → &lt;#t&gt;</li>');
  });

  it('shows the empty state for a non-XTM upload and refuses a missing file', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([TURTLE], { type: 'text/turtle' }), 'plain.ttl');
    const plain = await fetch(`${server.url}/xtm`, { method: 'POST', body: form });
    expect(plain.status).toBe(200);
    const html = await plain.text();
    expect(html).toContain('No topic was decoded.');
    expect(html).toContain('No association was decoded.');

    const missing = await postRaw(`${server.url}/xtm`, rawForm(rawPart('note', 'x')));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe(
      'the form needs a "file" field',
    );
  });

  it('answers the JSON xtm route for bytes and refuses a blank name', async () => {
    const server = await serve();
    const ok = await fetch(`${server.url}/api/xtm?name=${encodeURIComponent('map.xtm')}`, {
      method: 'POST',
      body: XTM_DOC,
    });
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      xtm: {
        ok: boolean;
        fileName: string;
        formatId: string;
        version?: string;
        topics: { ordinal: number; id?: string; names: { value: string }[] }[];
        associations: { ordinal: number; roles: { player: { k: string; v: string } }[] }[];
      };
    };
    expect(payload.xtm.ok).toBe(true);
    expect(payload.xtm.fileName).toBe('map.xtm');
    expect(payload.xtm.formatId).toBe('xtm');
    expect(payload.xtm.version).toBe('2.1');
    expect(payload.xtm.topics[0]).toMatchObject({
      ordinal: 1,
      id: 't',
      subjectIdentifiers: [],
      names: [{ value: 'Alpha' }],
    });
    expect(payload.xtm.associations[0]).toMatchObject({
      ordinal: 1,
      roles: [{ player: { k: 'topic', v: '#t' } }],
    });

    const refused = await fetch(`${server.url}/api/xtm?name=bad.xtm`, {
      method: 'POST',
      body: `<topicMap xmlns="${XTM_NS}" version="2.0"><topic/></topicMap>`,
    });
    expect(refused.status).toBe(200);
    const refusedPayload = (await refused.json()) as {
      xtm: { ok: boolean; refusals: { reason: string }[] };
    };
    expect(refusedPayload.xtm.ok).toBe(false);
    expect(refusedPayload.xtm.refusals[0]?.reason).toBe('decode-failed');

    for (const query of ['', '?name=', '?name=%20']) {
      const bad = await fetch(`${server.url}/api/xtm${query}`, {
        method: 'POST',
        body: 'x',
      });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(
        'xtm needs a non-blank name query parameter',
      );
    }
  });
});

const R2RML_DOC = [
  '@prefix rr: <http://www.w3.org/ns/r2rml#> .',
  '@prefix ex: <http://example.org/> .',
  '<http://example.org/M>',
  '  rr:logicalTable [ rr:tableName "People" ] ;',
  '  rr:subjectMap [ rr:template "http://example.org/p/{\\"ID\\"}" ] ;',
  '  rr:predicateObjectMap [ rr:predicate ex:name ; rr:objectMap [ rr:column "\\"Name\\"" ] ] .',
].join('\n');

describe('r2rml routes', () => {
  it('serves the no-script R2RML form and lifts a mapping with uploaded CSV tables', async () => {
    const server = await serve();
    const page = await fetch(`${server.url}/r2rml`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const formHtml = await page.text();
    expect(formHtml).toContain('action="/r2rml"');
    expect(formHtml).toContain('<input type="file" name="file" required>');
    expect(formHtml).toContain('<input type="file" name="tables" multiple>');
    expect(formHtml).not.toContain('<script');

    const mappingOnly = new FormData();
    mappingOnly.set('file', new Blob([R2RML_DOC], { type: 'text/turtle' }), 'mapping.r2rml.ttl');
    const read = await fetch(`${server.url}/r2rml`, { method: 'POST', body: mappingOnly });
    expect(read.status).toBe(200);
    const readHtml = await read.text();
    expect(readHtml).toContain('<h1>R2RML mapping</h1>');
    expect(readHtml).toContain('<h2 class="pg-r2rml-title">http://example.org/M</h2>');
    expect(readHtml).not.toContain('<h2>Lift</h2>');

    const withTables = new FormData();
    withTables.set('file', new Blob([R2RML_DOC], { type: 'text/turtle' }), 'mapping.r2rml.ttl');
    withTables.append(
      'tables',
      new Blob(['ID,Name\n1,Alice\n'], { type: 'text/csv' }),
      'People.csv',
    );
    const lifted = await fetch(`${server.url}/r2rml`, { method: 'POST', body: withTables });
    expect(lifted.status).toBe(200);
    const liftedHtml = await lifted.text();
    expect(liftedHtml).toContain('<h2>Lift</h2>');
    expect(liftedHtml).toContain('<h3>Triples</h3>');
    expect(liftedHtml).toContain(
      '<li><code>&lt;http://example.org/p/1&gt; &lt;http://example.org/name&gt; &quot;Alice&quot; .</code></li>',
    );
  });

  it('refuses a missing mapping file and unreadable or unnamed table parts', async () => {
    const server = await serve();
    const missing = await postRaw(`${server.url}/r2rml`, rawForm(rawPart('note', 'x')));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe(
      'the form needs a "file" field',
    );

    const unnamed = await postRaw(
      `${server.url}/r2rml`,
      rawForm(rawPart('file', R2RML_DOC, 'mapping.r2rml.ttl'), rawPart('tables', 'x')),
    );
    expect(unnamed.status).toBe(400);
    expect(((await unnamed.json()) as { error: string }).error).toBe(
      'a "tables" field needs a filename',
    );

    const tsv = await postRaw(
      `${server.url}/r2rml`,
      rawForm(
        rawPart('file', R2RML_DOC, 'mapping.r2rml.ttl'),
        rawPart('tables', 'A\tB\n1\t2\n', 't.tsv'),
      ),
    );
    expect(tsv.status).toBe(400);
    expect(((await tsv.json()) as { error: string }).error).toBe(
      'r2rml table upload refused: unsupported-format: table "t.tsv" decoded as tsv, not csv',
    );
  });

  it('answers the JSON r2rml route for bytes and refuses a blank name', async () => {
    const server = await serve();
    const ok = await fetch(`${server.url}/api/r2rml?name=${encodeURIComponent('map.r2rml.ttl')}`, {
      method: 'POST',
      body: R2RML_DOC,
    });
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      r2rml: {
        ok: boolean;
        fileName: string;
        formatId: string;
        triplesMaps: { id: string; logicalTable: { kind: string; value: string } }[];
        refusals: { reason: string }[];
      };
    };
    expect(payload.r2rml.ok).toBe(true);
    expect(payload.r2rml.fileName).toBe('map.r2rml.ttl');
    expect(payload.r2rml.formatId).toBe('r2rml');
    expect(payload.r2rml.triplesMaps).toHaveLength(1);
    expect(payload.r2rml.triplesMaps[0]?.id).toBe('http://example.org/M');
    expect(payload.r2rml.triplesMaps[0]?.logicalTable).toEqual({
      kind: 'tableName',
      value: 'People',
    });
    expect(payload.r2rml.refusals).toEqual([]);

    const refused = await fetch(`${server.url}/api/r2rml?name=empty.r2rml.ttl`, {
      method: 'POST',
      body: '',
    });
    expect(refused.status).toBe(200);
    const refusedPayload = (await refused.json()) as {
      r2rml: { ok: boolean; refusals: { reason: string }[] };
    };
    expect(refusedPayload.r2rml.ok).toBe(false);
    expect(refusedPayload.r2rml.refusals.length).toBeGreaterThan(0);

    for (const query of ['', '?name=', '?name=%20']) {
      const bad = await fetch(`${server.url}/api/r2rml${query}`, {
        method: 'POST',
        body: 'x',
      });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(
        'r2rml needs a non-blank name query parameter',
      );
    }
  });
});

const CLIF_DOC = '(cl-text T (cl-module ring (forall (x) (if (Cat x) (Animal x)))))';

describe('clif routes', () => {
  it('serves the no-script Common Logic form and reads a multipart upload', async () => {
    const server = await serve();
    const page = await fetch(`${server.url}/clif`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const formHtml = await page.text();
    expect(formHtml).toContain('action="/clif"');
    expect(formHtml).toContain('<input type="file" name="file" required>');
    expect(formHtml).not.toContain('<script');

    const form = new FormData();
    form.set('file', new Blob([CLIF_DOC], { type: 'text/plain' }), 'rules.clif');
    const response = await fetch(`${server.url}/clif`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<h1>Common Logic</h1>');
    expect(html).toContain('<p class="pg-file">rules.clif</p>');
    expect(html).toContain('<h2>Modules</h2>');
    expect(html).toContain('<h3 class="pg-clif-title">Sentence 1</h3>');
    expect(html).toContain('<dt>module</dt><dd><code>ring</code></dd>');
    expect(html).toContain('(forall (x) (implies (Cat ?x) (Animal ?x)))');
  });

  it('shows the empty state for a non-Common Logic upload and refuses a missing file', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([TURTLE], { type: 'text/turtle' }), 'plain.ttl');
    const plain = await fetch(`${server.url}/clif`, { method: 'POST', body: form });
    expect(plain.status).toBe(200);
    const html = await plain.text();
    expect(html).toContain('No sentence was decoded.');

    const missing = await postRaw(`${server.url}/clif`, rawForm(rawPart('note', 'x')));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe(
      'the form needs a "file" field',
    );
  });

  it('answers the JSON clif route for bytes and refuses a blank name', async () => {
    const server = await serve();
    const ok = await fetch(`${server.url}/api/clif?name=${encodeURIComponent('rules.clif')}`, {
      method: 'POST',
      body: CLIF_DOC,
    });
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      clif: {
        ok: boolean;
        fileName: string;
        formatId: string;
        syntax?: string;
        name?: string;
        modules: { name: string }[];
        sentences: { ordinal: number; module?: string; formula: { k: string } }[];
      };
    };
    expect(payload.clif.ok).toBe(true);
    expect(payload.clif.fileName).toBe('rules.clif');
    expect(payload.clif.formatId).toBe('clif');
    expect(payload.clif.syntax).toBe('clif');
    expect(payload.clif.name).toBe('T');
    expect(payload.clif.modules).toEqual([{ element: 'module', name: 'ring', imports: [] }]);
    expect(payload.clif.sentences[0]).toMatchObject({
      ordinal: 1,
      module: 'ring',
      formula: { k: 'forall' },
    });

    const refused = await fetch(`${server.url}/api/clif?name=bad.clif`, {
      method: 'POST',
      body: '(cl-text',
    });
    expect(refused.status).toBe(200);
    const refusedPayload = (await refused.json()) as {
      clif: { ok: boolean; refusals: { reason: string }[] };
    };
    expect(refusedPayload.clif.ok).toBe(false);
    expect(refusedPayload.clif.refusals[0]?.reason).toBe('decode-failed');

    for (const query of ['', '?name=', '?name=%20']) {
      const bad = await fetch(`${server.url}/api/clif${query}`, {
        method: 'POST',
        body: 'x',
      });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(
        'clif needs a non-blank name query parameter',
      );
    }
  });
});

const BIOPAX_DOC =
  '@prefix bp: <http://www.biopax.org/release/biopax-level3.owl#> .\n' +
  '@prefix ex: <https://example.org/> .\n' +
  'ex:p a bp:Protein ; bp:displayName "Alpha"@en ; bp:entityReference ex:r .\n' +
  'ex:r a bp:ProteinReference ; bp:standardName "Protein one" .\n';

describe('biopax routes', () => {
  it('serves the no-script BioPAX form and reads a multipart upload', async () => {
    const server = await serve();
    const page = await fetch(`${server.url}/biopax`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const formHtml = await page.text();
    expect(formHtml).toContain('action="/biopax"');
    expect(formHtml).toContain('<input type="file" name="file" required>');
    expect(formHtml).not.toContain('<script');

    const form = new FormData();
    form.set('file', new Blob([BIOPAX_DOC], { type: 'text/turtle' }), 'pathway.biopax.ttl');
    const response = await fetch(`${server.url}/biopax`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<h1>BioPAX pathway</h1>');
    expect(html).toContain('<p class="pg-file">pathway.biopax.ttl</p>');
    expect(html).toContain(
      '<h3 class="pg-biopax-title">Entity 1 <span class="pg-kind">level 3</span></h3>',
    );
    expect(html).toContain('<dt>IRI</dt><dd><code>https://example.org/p</code></dd>');
    expect(html).toContain('<dt>classes</dt><dd><code>Protein</code></dd>');
    expect(html).toContain('<dt>displayName</dt><dd>Alpha@en</dd>');
  });

  it('shows the empty state for a non-BioPAX upload and refuses a missing file', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([TURTLE], { type: 'text/turtle' }), 'plain.ttl');
    const plain = await fetch(`${server.url}/biopax`, { method: 'POST', body: form });
    expect(plain.status).toBe(200);
    const html = await plain.text();
    expect(html).toContain('No BioPAX entity was decoded.');

    const missing = await postRaw(`${server.url}/biopax`, rawForm(rawPart('note', 'x')));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe(
      'the form needs a "file" field',
    );
  });

  it('answers the JSON biopax route for bytes and refuses a blank name', async () => {
    const server = await serve();
    const ok = await fetch(
      `${server.url}/api/biopax?name=${encodeURIComponent('pathway.biopax.ttl')}`,
      {
        method: 'POST',
        body: BIOPAX_DOC,
      },
    );
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      biopax: {
        ok: boolean;
        fileName: string;
        formatId: string;
        entities: {
          ordinal: number;
          iri: string;
          level: number;
          classes: string[];
          properties: { term: string; value: string }[];
        }[];
      };
    };
    expect(payload.biopax.ok).toBe(true);
    expect(payload.biopax.fileName).toBe('pathway.biopax.ttl');
    expect(payload.biopax.formatId).toBe('biopax');
    expect(payload.biopax.entities[0]).toMatchObject({
      ordinal: 1,
      iri: 'https://example.org/p',
      level: 3,
      classes: ['Protein'],
      properties: [
        { term: 'displayName', value: 'Alpha@en' },
        { term: 'entityReference', value: 'https://example.org/r' },
      ],
    });

    const refused = await fetch(`${server.url}/api/biopax?name=bad.biopax.owl`, {
      method: 'POST',
      body: '<owl:Ontology',
    });
    expect(refused.status).toBe(200);
    const refusedPayload = (await refused.json()) as {
      biopax: { ok: boolean; refusals: { reason: string }[] };
    };
    expect(refusedPayload.biopax.ok).toBe(false);
    expect(refusedPayload.biopax.refusals[0]?.reason).toBe('decode-failed');

    for (const query of ['', '?name=', '?name=%20']) {
      const bad = await fetch(`${server.url}/api/biopax${query}`, {
        method: 'POST',
        body: 'x',
      });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(
        'biopax needs a non-blank name query parameter',
      );
    }
  });
});

const RULEML_DOC =
  '<RuleML xmlns="http://ruleml.org/spec"><Assert>' +
  '<Atom><op><Rel>p</Rel></op><Ind>a</Ind></Atom>' +
  '</Assert></RuleML>';

describe('ruleml routes', () => {
  it('serves the no-script RuleML form and reads a multipart upload', async () => {
    const server = await serve();
    const page = await fetch(`${server.url}/ruleml`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const formHtml = await page.text();
    expect(formHtml).toContain('action="/ruleml"');
    expect(formHtml).toContain('<input type="file" name="file" required>');
    expect(formHtml).not.toContain('<script');

    const form = new FormData();
    form.set('file', new Blob([RULEML_DOC], { type: 'application/xml' }), 'rules.ruleml');
    const response = await fetch(`${server.url}/ruleml`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await response.text();
    expect(html).toContain('<h1>RuleML rules</h1>');
    expect(html).toContain('<p class="pg-file">rules.ruleml</p>');
    expect(html).toContain(
      '<h3 class="pg-ruleml-title">Formula 1 <span class="pg-kind">atom · assert</span></h3>',
    );
    expect(html).toContain('<dt>formula</dt><dd><code>(p a)</code></dd>');
  });

  it('shows the empty state for a non-RuleML upload and refuses a missing file', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([TURTLE], { type: 'text/turtle' }), 'plain.ttl');
    const plain = await fetch(`${server.url}/ruleml`, { method: 'POST', body: form });
    expect(plain.status).toBe(200);
    const html = await plain.text();
    expect(html).toContain('No RuleML formula was decoded.');

    const missing = await postRaw(`${server.url}/ruleml`, rawForm(rawPart('note', 'x')));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe(
      'the form needs a "file" field',
    );
  });

  it('answers the JSON ruleml route for bytes and refuses a blank name', async () => {
    const server = await serve();
    const ok = await fetch(`${server.url}/api/ruleml?name=${encodeURIComponent('rules.ruleml')}`, {
      method: 'POST',
      body: RULEML_DOC,
    });
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      ruleml: {
        ok: boolean;
        fileName: string;
        formatId: string;
        formulas: {
          ordinal: number;
          performative: string;
          formula: { k: string; rel: string; a: { t: string; v: string }[] };
        }[];
      };
    };
    expect(payload.ruleml.ok).toBe(true);
    expect(payload.ruleml.fileName).toBe('rules.ruleml');
    expect(payload.ruleml.formatId).toBe('ruleml');
    expect(payload.ruleml.formulas[0]).toMatchObject({
      ordinal: 1,
      performative: 'assert',
      formula: { k: 'atom', rel: 'p', a: [{ t: 'i', v: 'a' }] },
    });

    const refused = await fetch(`${server.url}/api/ruleml?name=bad.ruleml`, {
      method: 'POST',
      body: '<RuleML',
    });
    expect(refused.status).toBe(200);
    const refusedPayload = (await refused.json()) as {
      ruleml: { ok: boolean; refusals: { reason: string }[] };
    };
    expect(refusedPayload.ruleml.ok).toBe(false);
    expect(refusedPayload.ruleml.refusals[0]?.reason).toBe('decode-failed');

    for (const query of ['', '?name=', '?name=%20']) {
      const bad = await fetch(`${server.url}/api/ruleml${query}`, {
        method: 'POST',
        body: 'x',
      });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(
        'ruleml needs a non-blank name query parameter',
      );
    }
  });
});

const WIKITEXT_DOC = 'Lead.\n== Alpha ==\nSee [[Beta|b]] and {{cite|k=v}}.\n';

describe('wikitext routes', () => {
  it('serves the no-script wikitext form and reads a multipart upload', async () => {
    const server = await serve();
    const page = await fetch(`${server.url}/wikitext`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const formHtml = await page.text();
    expect(formHtml).toContain('action="/wikitext"');
    expect(formHtml).toContain('<input type="file" name="file" required>');
    expect(formHtml).not.toContain('<script');

    const form = new FormData();
    form.set('file', new Blob([WIKITEXT_DOC], { type: 'text/plain' }), 'page.wiki');
    const response = await fetch(`${server.url}/wikitext`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>Wikitext page</h1>');
    expect(html).toContain('<p class="pg-file">page.wiki</p>');
    expect(html).toContain(
      '<h3 class="pg-wikitext-title">Section 1 <span class="pg-kind">level 2</span></h3>',
    );
    expect(html).toContain('<code>Beta</code>');
    expect(html).toContain('<span class="pg-kind">cite</span>');
  });

  it('shows the empty state for a non-wikitext upload and refuses a missing file', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([TURTLE], { type: 'text/turtle' }), 'plain.ttl');
    const plain = await fetch(`${server.url}/wikitext`, { method: 'POST', body: form });
    expect(plain.status).toBe(200);
    const html = await plain.text();
    expect(html).toContain('No Wikitext section was decoded.');

    const missing = await postRaw(`${server.url}/wikitext`, rawForm(rawPart('note', 'x')));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe(
      'the form needs a "file" field',
    );
  });

  it('answers the JSON wikitext route for bytes and refuses a blank name', async () => {
    const server = await serve();
    const ok = await fetch(`${server.url}/api/wikitext?name=${encodeURIComponent('page.wiki')}`, {
      method: 'POST',
      body: WIKITEXT_DOC,
    });
    expect(ok.status).toBe(200);
    const payload = (await ok.json()) as {
      wikitext: {
        ok: boolean;
        fileName: string;
        formatId: string;
        sections: { kind: string }[];
        links: { target: string }[];
      };
    };
    expect(payload.wikitext.ok).toBe(true);
    expect(payload.wikitext.fileName).toBe('page.wiki');
    expect(payload.wikitext.formatId).toBe('wikitext');
    expect(payload.wikitext.sections.map((section) => section.kind)).toEqual([
      'preamble',
      'heading',
    ]);
    expect(payload.wikitext.links[0]?.target).toBe('Beta');

    for (const query of ['', '?name=', '?name=%20']) {
      const bad = await fetch(`${server.url}/api/wikitext${query}`, { method: 'POST', body: 'x' });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(
        'wikitext needs a non-blank name query parameter',
      );
    }
  });
});

const DSN_DOC = '[Warehouse]\nDriver={PostgreSQL}\nPwd=topsecret\n';

describe('dsn routes', () => {
  it('serves the no-script DSN form and reads a multipart upload without the credential', async () => {
    const server = await serve();
    const page = await fetch(`${server.url}/dsn`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const formHtml = await page.text();
    expect(formHtml).toContain('action="/dsn"');
    expect(formHtml).toContain('<input type="file" name="file" required>');
    expect(formHtml).not.toContain('<script');

    const form = new FormData();
    form.set('file', new Blob([DSN_DOC], { type: 'text/plain' }), 'warehouse.dsn');
    const response = await fetch(`${server.url}/dsn`, { method: 'POST', body: form });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>DSN descriptor</h1>');
    expect(html).toContain('<p class="pg-file">warehouse.dsn</p>');
    expect(html).toContain('<code>Warehouse</code>');
    expect(html).toContain('<dt>value</dt><dd><code>present</code> (withheld)</dd>');
    expect(html).not.toContain('topsecret');
  });

  it('shows the empty state for a non-DSN upload and refuses a missing file', async () => {
    const server = await serve();
    const form = new FormData();
    form.set('file', new Blob([TURTLE], { type: 'text/turtle' }), 'plain.ttl');
    const plain = await fetch(`${server.url}/dsn`, { method: 'POST', body: form });
    expect(plain.status).toBe(200);
    const html = await plain.text();
    expect(html).toContain('No DSN parameter was decoded.');

    const missing = await postRaw(`${server.url}/dsn`, rawForm(rawPart('note', 'x')));
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe(
      'the form needs a "file" field',
    );
  });

  it('answers the JSON dsn route for bytes and refuses a blank name', async () => {
    const server = await serve();
    const ok = await fetch(`${server.url}/api/dsn?name=${encodeURIComponent('warehouse.dsn')}`, {
      method: 'POST',
      body: DSN_DOC,
    });
    expect(ok.status).toBe(200);
    const text = await ok.text();
    expect(text).not.toContain('topsecret');
    const payload = JSON.parse(text) as {
      dsn: {
        ok: boolean;
        fileName: string;
        formatId: string;
        sections: { name: string }[];
        parameters: { key: string; secret: boolean; value?: string }[];
      };
    };
    expect(payload.dsn.ok).toBe(true);
    expect(payload.dsn.fileName).toBe('warehouse.dsn');
    expect(payload.dsn.formatId).toBe('dsn');
    expect(payload.dsn.sections[0]?.name).toBe('Warehouse');
    const password = payload.dsn.parameters.find((parameter) => parameter.key === 'Pwd');
    expect(password).toMatchObject({ secret: true });
    expect(password?.value).toBeUndefined();

    const refused = await fetch(`${server.url}/api/dsn?name=bad.dsn`, {
      method: 'POST',
      body: 'postgresql://',
    });
    expect(refused.status).toBe(200);
    const refusedPayload = (await refused.json()) as {
      dsn: { ok: boolean; refusals: { reason: string }[] };
    };
    expect(refusedPayload.dsn.ok).toBe(false);
    expect(refusedPayload.dsn.refusals[0]?.reason).toBe('decode-failed');

    for (const query of ['', '?name=', '?name=%20']) {
      const bad = await fetch(`${server.url}/api/dsn${query}`, { method: 'POST', body: 'x' });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(
        'dsn needs a non-blank name query parameter',
      );
    }
  });
});
