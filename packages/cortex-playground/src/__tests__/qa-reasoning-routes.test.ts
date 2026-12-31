/**
 * The question and reasoning page routes over a real socket: the no-script forms, a question
 * answered from pasted passages with named and numbered lines, an uploaded passage file, the
 * no-passages outcome, a blank-question refusal, an ontology document pasted and uploaded, and
 * the refusals for missing documents, malformed JSON and a document the reasoner rejects.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import type { CapabilityTile } from '../index.js';

const KEY = 'qa-reasoning-test-key';
const BOUNDARY = 'qa-reasoning-boundary';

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
  const root = mkdtempSync(join(tmpdir(), 'cortex-qa-reasoning-'));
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

const DOCUMENT = JSON.stringify({
  id: 'animals',
  classes: [
    { id: 'Agent', subClassOf: ['Thing'] },
    { id: 'Customer', subClassOf: ['Agent'] },
  ],
  properties: [{ id: 'name', kind: 'datatype', domain: 'Agent', range: 'xsd:string' }],
});

describe('question and reasoning routes', () => {
  it('serves the no-script forms and links both from the studio', async () => {
    const server = await serve();
    const studio = await fetch(`${server.url}/studio`);
    expect(studio.status).toBe(200);
    const studioHtml = await studio.text();
    expect(studioHtml).toContain('<a href="/qa">Knowledge questions</a>');
    expect(studioHtml).toContain('<a href="/reasoning">Ontology reasoning</a>');

    const questionForm = await fetch(`${server.url}/qa`);
    expect(questionForm.status).toBe(200);
    expect(questionForm.headers.get('content-type')).toContain('text/html');
    const questionHtml = await questionForm.text();
    expect(questionHtml).toContain(
      '<form method="post" action="/qa" enctype="multipart/form-data">',
    );
    expect(questionHtml).toContain('name="question"');
    expect(questionHtml).toContain('name="passages"');
    expect(questionHtml).toContain('name="file"');
    expect(questionHtml).not.toContain('<script');

    const reasoningForm = await fetch(`${server.url}/reasoning`);
    expect(reasoningForm.status).toBe(200);
    const reasoningHtml = await reasoningForm.text();
    expect(reasoningHtml).toContain(
      '<form method="post" action="/reasoning" enctype="multipart/form-data">',
    );
    expect(reasoningHtml).toContain('name="document"');
    expect(reasoningHtml).toContain('name="file"');
    expect(reasoningHtml).not.toContain('<script');
  });

  it('answers a question from pasted passages and names the cited passage', async () => {
    const server = await serve();
    const body = rawForm(
      rawPart('question', 'what keeps hot entries?'),
      rawPart('passages', 'cache: The cache keeps hot entries.\nArchive notes run at noon.'),
    );
    const response = await postRaw(`${server.url}/qa`, body);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>Knowledge question</h1>');
    expect(html).toContain('what keeps hot entries?');
    expect(html).toContain('<p class="pg-answer">The cache keeps hot entries.</p>');
    expect(html).toContain('<li class="pg-hit"><code>cache</code>');
    expect(html).toContain('<span class="pg-terms">keeps, hot, entries</span>');
  });

  it('numbers unnamed pasted lines and reads an uploaded passage file', async () => {
    const server = await serve();
    const pasted = rawForm(
      rawPart('question', 'alpha marker'),
      rawPart('passages', 'Alpha marker lives soon.\n\nBeta line is quiet.\n'),
    );
    const fromPasted = await postRaw(`${server.url}/qa`, pasted);
    expect(fromPasted.status).toBe(200);
    const pastedHtml = await fromPasted.text();
    expect(pastedHtml).toContain('<p class="pg-answer">Alpha marker lives soon.</p>');
    expect(pastedHtml).toContain('<li class="pg-hit"><code>pasted-1</code>');

    const uploaded = rawForm(
      rawPart('question', 'gamma marker'),
      rawPart('passages', ''),
      rawPart('file', 'Gamma passage has marker.\n', 'notes.txt'),
    );
    const fromFile = await postRaw(`${server.url}/qa`, uploaded);
    expect(fromFile.status).toBe(200);
    const fileHtml = await fromFile.text();
    expect(fileHtml).toContain('<p class="pg-answer">Gamma passage has marker.</p>');
    expect(fileHtml).toContain('<li class="pg-hit"><code>file-1</code>');
  });

  it('refuses a blank question and reports the no-passages outcome', async () => {
    const server = await serve();
    const blank = await postRaw(`${server.url}/qa`, rawForm(rawPart('question', '   ')));
    expect(blank.status).toBe(400);
    expect(((await blank.json()) as { error: string }).error).toContain('"question"');

    const noPassages = await postRaw(
      `${server.url}/qa`,
      rawForm(rawPart('question', 'anything at all?')),
    );
    expect(noPassages.status).toBe(200);
    expect(await noPassages.text()).toContain('no-passages');
  });

  it('reasons over a pasted ontology document with warnings, classes and properties', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('document', DOCUMENT)),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>Ontology reasoning</h1>');
    expect(html).toContain('<code>Customer</code>');
    expect(html).toContain('Agent → Thing');
    expect(html).toContain('Undeclared references: Thing');
    expect(html).toContain('<li class="pg-property"><code>name</code>');
  });

  it('reasons over an uploaded ontology file and refuses bad documents', async () => {
    const server = await serve();
    const uploaded = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('document', ''), rawPart('file', DOCUMENT, 'ontology.json')),
    );
    expect(uploaded.status).toBe(200);
    expect(await uploaded.text()).toContain('<code>Agent</code>');

    const malformed = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('document', '{not json')),
    );
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { error: string }).error).toContain('not valid JSON');

    const rejected = await postRaw(`${server.url}/reasoning`, rawForm(rawPart('document', '{}')));
    expect(rejected.status).toBe(400);
    expect(((await rejected.json()) as { error: string }).error).toContain('ontology id');

    const missing = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('document', ''), rawPart('file', '')),
    );
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toContain('"document"');

    const duplicateFiles = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('file', DOCUMENT, 'one.json'), rawPart('file', DOCUMENT, 'two.json')),
    );
    expect(duplicateFiles.status).toBe(400);
    expect(((await duplicateFiles.json()) as { error: string }).error).toContain('more than one');
  });

  it('refuses a question form that carries more than one passage file', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/qa`,
      rawForm(
        rawPart('question', 'alpha'),
        rawPart('file', 'Alpha passage.\n', 'one.txt'),
        rawPart('file', 'Beta passage.\n', 'two.txt'),
      ),
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain('more than one');
  });
});
