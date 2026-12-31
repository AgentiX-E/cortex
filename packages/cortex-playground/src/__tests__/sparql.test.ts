/**
 * The SPARQL workbench: the embedded Oxigraph adapter against the core `QueryPort` contract, the
 * JSON and form routes, and the rendered result page. Every refusal code is exercised so a broken
 * binding fails as a named outcome rather than an HTTP 500.
 */
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { RDF, XSD, iri, literal, type QueryAnswer } from '@agentix-e/cortex-core/ontology';
import { openQueueFile, startPlaygroundServer } from '../node/index.js';
import type { RunningPlayground } from '../node/index.js';
import { SPARQL_DATA_FORMATS, answerJson, sparqlOverText } from '../node/sparql-engine.js';
import { createDefaultProposer } from '../node/providers.js';
import { renderSparqlFormPage, renderSparqlPage } from '../portal.js';
import type { CapabilityTile } from '../index.js';

const BOUNDARY = 'sparql-boundary';
const roots: string[] = [];
const servers: RunningPlayground[] = [];
const stubs: Server[] = [];

function tile(): CapabilityTile {
  return {
    id: 'cap-1',
    label: 'sparql workbench',
    state: 'product',
    gated: false,
    checks: { d1: true, d2: true, d3: true, d4: true },
    site: 'packages/cortex-playground/src/node/server.ts',
  };
}

async function serve(
  env: Readonly<Record<string, string | undefined>> = {},
): Promise<RunningPlayground> {
  const root = mkdtempSync(join(tmpdir(), 'cortex-sparql-'));
  roots.push(root);
  const server = await startPlaygroundServer({
    tiles: [tile()],
    approvalKey: 'sparql-key',
    store: openQueueFile(join(root, 'queue.json')),
    env,
  });
  servers.push(server);
  return server;
}

afterEach(async () => {
  while (servers.length > 0) await (servers.pop() as RunningPlayground).close();
  while (stubs.length > 0) {
    const stub = stubs.pop() as Server;
    await new Promise<void>((resolve) => stub.close(() => resolve()));
  }
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});

const DATA = '@prefix ex: <http://example.org/> .\nex:alice ex:name "Alice"@en .\n';

function rawPart(name: string, content: string): string {
  return `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${content}\r\n`;
}

function rawForm(...parts: string[]): string {
  return parts.join('') + `--${BOUNDARY}--\r\n`;
}

async function postForm(url: string, body: string): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    body,
  });
}

describe('the embedded query binding', () => {
  it('answers SELECT with declared variables and core terms', () => {
    const outcome = sparqlOverText(
      'SELECT ?s ?name WHERE { ?s <http://example.org/name> ?name }',
      '<http://example.org/alice> <http://example.org/name> "Alice" .\n',
      'ntriples',
    );
    expect(outcome).toEqual({
      ok: true,
      kind: 'select',
      variables: ['s', 'name'],
      rows: [
        {
          s: iri('http://example.org/alice'),
          name: literal('Alice', `${XSD}string`),
        },
      ],
    });
  });

  it('keeps language tags and direction on projected literals', () => {
    const outcome = sparqlOverText(
      'SELECT ?name WHERE { ?s <http://example.org/name> ?name }',
      '@prefix ex: <http://example.org/> .\nex:alice ex:name "Alice"@en .\n',
      'turtle',
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok && outcome.kind === 'select') {
      expect(outcome.rows[0]?.['name']).toEqual({
        kind: 'literal',
        value: 'Alice',
        datatype: `${RDF}langString`,
        language: 'en',
      });
    }
  });

  it('answers ASK with a boolean and CONSTRUCT with core quads', () => {
    const one = '<http://example.org/a> <http://example.org/p> "v" .\n';
    const ask = sparqlOverText('ASK { ?s ?p ?o }', one, 'ntriples');
    expect(ask).toEqual({ ok: true, kind: 'ask', boolean: true });

    const empty = sparqlOverText('ASK { ?s ?p ?o }', '', 'ntriples');
    expect(empty).toEqual({ ok: true, kind: 'ask', boolean: false });

    const built = sparqlOverText(
      'CONSTRUCT { ?s <http://example.org/q> ?o } WHERE { ?s ?p ?o }',
      one,
      'ntriples',
    );
    expect(built.ok).toBe(true);
    if (built.ok && built.kind === 'construct') {
      expect(built.quads).toEqual([
        { s: iri('http://example.org/a'), p: iri('http://example.org/q'), o: literal('v') },
      ]);
    }
  });

  it('derives wildcard variables from the first rows and reads aggregate aliases', () => {
    const wildcard = sparqlOverText('SELECT * WHERE { ?s ?p ?o }', DATA, 'turtle');
    expect(wildcard.ok).toBe(true);
    if (wildcard.ok && wildcard.kind === 'select') {
      expect(wildcard.variables).toEqual(['o', 'p', 's']);
    }
    const aggregate = sparqlOverText(
      'SELECT (COUNT(?o) AS ?count) WHERE { ?s ?p ?o }',
      DATA,
      'turtle',
    );
    expect(aggregate.ok).toBe(true);
    if (aggregate.ok && aggregate.kind === 'select') {
      expect(aggregate.variables).toEqual(['count']);
    }
    const distinct = sparqlOverText('SELECT DISTINCT ?s WHERE { ?s ?p ?o }', DATA, 'turtle');
    expect(distinct.ok).toBe(true);
    if (distinct.ok && distinct.kind === 'select') expect(distinct.variables).toEqual(['s']);
    const spaced = sparqlOverText('SELECT ?s  ?o WHERE { ?s ?p ?o }', DATA, 'turtle');
    expect(spaced.ok).toBe(true);
    if (spaced.ok && spaced.kind === 'select') expect(spaced.variables).toEqual(['s', 'o']);
  });

  it('projects a blank node result as a core blank term', () => {
    const outcome = sparqlOverText(
      'SELECT ?s WHERE { ?s <http://ex/p> "v" }',
      '_:b1 <http://ex/p> "v" .\n',
      'ntriples',
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok && outcome.kind === 'select') {
      expect(outcome.rows[0]?.['s']).toMatchObject({ kind: 'blank' });
    }
  });

  it('keeps a directional language literal and projects an RDF 1.2 triple term', () => {
    const directional = sparqlOverText(
      'SELECT ?o WHERE { ?s ?p ?o }',
      '@prefix ex: <http://ex/> .\nex:a ex:p "v"@ar--rtl .\n',
      'turtle',
    );
    expect(directional.ok).toBe(true);
    if (directional.ok && directional.kind === 'select') {
      expect(directional.rows[0]?.['o']).toEqual({
        kind: 'literal',
        value: 'v',
        datatype: `${RDF}dirLangString`,
        language: 'ar',
        direction: 'rtl',
      });
    }
    const leftToRight = sparqlOverText(
      'SELECT ?o WHERE { ?s ?p ?o }',
      '@prefix ex: <http://ex/> .\nex:a ex:p "w"@en--ltr .\n',
      'turtle',
    );
    expect(leftToRight.ok).toBe(true);
    if (leftToRight.ok && leftToRight.kind === 'select') {
      expect(leftToRight.rows[0]?.['o']).toMatchObject({ direction: 'ltr', language: 'en' });
    }
    const triple = sparqlOverText(
      'SELECT ?o WHERE { ?s ?p ?o }',
      '@prefix ex: <http://ex/> .\nex:a ex:p <<( ex:b ex:q ex:c )>> .\n',
      'turtle',
    );
    expect(triple.ok).toBe(true);
    if (triple.ok && triple.kind === 'select') {
      expect(triple.rows[0]?.['o']).toEqual({
        kind: 'triple',
        subject: iri('http://ex/b'),
        predicate: iri('http://ex/q'),
        object: iri('http://ex/c'),
      });
    }
    const built = sparqlOverText(
      'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
      '@prefix ex: <http://ex/> .\nex:a ex:p <<( ex:b ex:q ex:c )>> .\n',
      'turtle',
    );
    expect(built.ok).toBe(true);
    if (built.ok && built.kind === 'construct') {
      expect(built.quads[0]?.o.kind).toBe('triple');
    }
  });

  it('parses a SELECT with no WHERE keyword and wildcard with rows', () => {
    const noWhere = sparqlOverText('SELECT ?s { ?s ?p ?o }', DATA, 'turtle');
    expect(noWhere.ok).toBe(true);
    if (noWhere.ok && noWhere.kind === 'select') expect(noWhere.variables).toEqual(['s']);
    const star = sparqlOverText('SELECT * { ?s ?p ?o }', DATA, 'turtle');
    expect(star.ok).toBe(true);
    if (star.ok && star.kind === 'select') expect(star.variables).toEqual(['o', 'p', 's']);
  });

  it('refuses every unanswerable shape with a closed code', () => {
    expect(sparqlOverText('SELECT ?s WHERE { ?s', '', 'ntriples')).toMatchObject({
      ok: false,
      code: 'syntax',
    });
    expect(sparqlOverText('SELECT * WHERE { ?s ?p ?o }', 'not turtle', 'turtle')).toMatchObject({
      ok: false,
      code: 'syntax',
      detail: expect.stringContaining('data graph:'),
    });
    expect(sparqlOverText('DESCRIBE <http://example.org/a>', '', 'ntriples')).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(sparqlOverText('ASK { ?s ?p ?o }', '', 'ntriples', 0)).toEqual({
      ok: true,
      kind: 'ask',
      boolean: false,
    });
    const big = sparqlOverText(
      'SELECT * WHERE { ?s ?p ?o }',
      DATA.replace('"Alice"', '"A"') + '<http://example.org/b> <http://example.org/p> "v" .\n',
      'turtle',
      1 as number,
    );
    expect(big).toMatchObject({ ok: false, code: 'limit' });
    const constructBig = sparqlOverText(
      'CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }',
      '<http://example.org/a> <http://example.org/p> "v" .\n<http://example.org/b> <http://example.org/p> "v" .\n',
      'ntriples',
      1,
    );
    expect(constructBig).toMatchObject({ ok: false, code: 'limit' });
    expect(SPARQL_DATA_FORMATS).toEqual(['turtle', 'ntriples', 'nquads', 'trig']);
  });
});

describe('answerJson and the SPARQL pages', () => {
  it('projects every answer kind, including a triple-term value', () => {
    const triple = {
      kind: 'triple' as const,
      subject: iri('http://example.org/a'),
      predicate: iri('http://example.org/p'),
      object: literal('v'),
    };
    expect(answerJson({ ok: true, kind: 'ask', boolean: false })).toEqual({
      kind: 'ask',
      boolean: false,
    });
    expect(
      answerJson({
        ok: true,
        kind: 'construct',
        quads: [
          { s: iri('http://example.org/a'), p: iri('http://example.org/p'), o: literal('v') },
        ],
      }),
    ).toEqual({
      kind: 'construct',
      count: 1,
      quads: [
        {
          s: { kind: 'iri', value: 'http://example.org/a' },
          p: { kind: 'iri', value: 'http://example.org/p' },
          o: { kind: 'literal', value: 'v', datatype: `${XSD}string` },
        },
      ],
    });
    const answer: QueryAnswer = {
      ok: true,
      kind: 'select',
      variables: ['t', 'lang', 'dir', 'b'],
      rows: [
        {
          t: triple,
          lang: { kind: 'literal', value: 'x', datatype: `${RDF}langString`, language: 'en' },
          dir: {
            kind: 'literal',
            value: 'y',
            datatype: `${RDF}dirLangString`,
            language: 'ar',
            direction: 'rtl',
          },
          b: { kind: 'blank', label: 'n1' },
        },
      ],
    };
    expect(answerJson(answer)).toEqual({
      kind: 'select',
      variables: ['t', 'lang', 'dir', 'b'],
      rows: [
        {
          t: {
            kind: 'triple',
            subject: JSON.stringify({ kind: 'iri', value: 'http://example.org/a' }),
            predicate: 'http://example.org/p',
            object: JSON.stringify({ kind: 'literal', value: 'v', datatype: `${XSD}string` }),
          },
          lang: { kind: 'literal', value: 'x', datatype: `${RDF}langString`, language: 'en' },
          dir: {
            kind: 'literal',
            value: 'y',
            datatype: `${RDF}dirLangString`,
            language: 'ar',
            direction: 'rtl',
          },
          b: { kind: 'blank', label: 'n1' },
        },
      ],
    });
  });

  it('renders the form and every outcome branch', () => {
    expect(renderSparqlFormPage()).toContain('action="/sparql"');
    const refusal = renderSparqlPage({
      ok: false,
      code: 'syntax',
      detail: 'bad <query>',
    });
    expect(refusal).toContain('refused (syntax)');
    expect(refusal).toContain('bad &lt;query&gt;');
    expect(renderSparqlPage({ ok: true, kind: 'ask', boolean: true })).toContain(
      'ASK: <code>true</code>',
    );
    expect(
      renderSparqlPage({
        ok: true,
        kind: 'construct',
        quads: [
          { s: iri('http://example.org/a'), p: iri('http://example.org/p'), o: literal('v') },
        ],
      }),
    ).toContain('CONSTRUCT: 1 statement(s)');
    expect(renderSparqlPage({ ok: true, kind: 'construct', quads: [] })).toContain(
      'No statements were constructed.',
    );
    expect(renderSparqlPage({ ok: true, kind: 'select', variables: ['s'], rows: [] })).toContain(
      'The SELECT returned no rows.',
    );
    const table = renderSparqlPage({
      ok: true,
      kind: 'select',
      variables: ['s', 'o'],
      rows: [{ s: iri('http://example.org/a') }],
    });
    expect(table).toContain('<th>s</th><th>o</th>');
    expect(table).toContain('&lt;http://example.org/a&gt;');
    expect(table).toContain('<td></td>');
  });
});

describe('SPARQL routes', () => {
  it('runs the workbench form and the JSON route, and refuses bad input', async () => {
    const server = await serve();
    expect((await fetch(`${server.url}/sparql`)).status).toBe(200);

    const form = await postForm(
      `${server.url}/sparql`,
      rawForm(
        rawPart('format', 'turtle'),
        rawPart('data', DATA),
        rawPart('query', 'SELECT ?s WHERE { ?s ?p ?o }'),
      ),
    );
    expect(form.status).toBe(200);
    expect(await form.text()).toContain('SELECT: 1 row(s)');

    const formAsk = await postForm(
      `${server.url}/sparql`,
      rawForm(rawPart('query', 'ASK { ?s ?p ?o }')),
    );
    expect(formAsk.status).toBe(200);
    expect(await formAsk.text()).toContain('ASK: <code>false</code>');

    const formBad = await postForm(`${server.url}/sparql`, rawForm(rawPart('query', '   ')));
    expect(formBad.status).toBe(400);
    const formFormat = await postForm(
      `${server.url}/sparql`,
      rawForm(rawPart('query', 'ASK { ?s ?p ?o }'), rawPart('format', 'xml')),
    );
    expect(formFormat.status).toBe(400);
    expect(await formFormat.json()).toEqual({
      error: 'format must be one of turtle, ntriples, nquads, trig',
    });

    const select = await fetch(`${server.url}/api/sparql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'SELECT ?s WHERE { ?s ?p ?o }',
        data: DATA,
        format: 'turtle',
      }),
    });
    expect(select.status).toBe(200);
    expect(await select.json()).toEqual({
      sparql: {
        kind: 'select',
        variables: ['s'],
        rows: [{ s: { kind: 'iri', value: 'http://example.org/alice' } }],
      },
    });

    const refused = await fetch(`${server.url}/api/sparql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'SELECT ?s WHERE { ?s', data: '' }),
    });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      error: expect.stringContaining('sparql refused (syntax)'),
    });

    const badBodies: unknown[] = [
      [],
      {},
      { query: '  ' },
      { query: 'ASK { ?s ?p ?o }', data: 3 },
      { query: 'ASK { ?s ?p ?o }', format: 3 },
      { query: 'ASK { ?s ?p ?o }', format: 'xml' },
      { query: 'ASK { ?s ?p ?o }', maxRows: 0 },
      { query: 'ASK { ?s ?p ?o }', maxRows: '3' },
    ];
    for (const body of badBodies) {
      const response = await fetch(`${server.url}/api/sparql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
  });
});

describe('default host providers', () => {
  it('returns undefined without an API key and calls an OpenAI-compatible endpoint with it', async () => {
    expect(createDefaultProposer({})).toBeUndefined();
    expect(createDefaultProposer({ DEEPSEEK_API_KEY: '  ' })).toBeUndefined();
    expect(createDefaultProposer({ DEEPSEEK_API_KEY: 'k' })).toBeDefined();

    const seen: { url: string; auth: string | undefined; body: string }[] = [];
    const replies = [
      '{"answer":"Alice is named.","citations":["passage-1"]}',
      '{"answer":"Alice again.","citations":["passage-1"]}',
      '{"answer":"","citations":["passage-1"]}',
      '{"answer":"x","citations":[1]}',
      'not json',
    ];
    const stub = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += String(chunk)));
      req.on('end', () => {
        seen.push({ url: req.url ?? '', auth: req.headers.authorization, body });
        const content = replies.shift() ?? '{"answer":"x","citations":["passage-1"]}';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content } }], usage: {} }));
      });
    });
    stubs.push(stub);
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', () => resolve()));
    const address = stub.address();
    if (address === null || typeof address === 'string') throw new Error('stub did not bind');
    const proposer = createDefaultProposer({
      DEEPSEEK_API_KEY: 'test-key',
      DEEPSEEK_BASE_URL: `http://127.0.0.1:${address.port}`,
    });
    expect(proposer).toBeDefined();
    const ask = await (proposer as NonNullable<typeof proposer>)({
      question: 'Who is Alice?',
      passages: [{ id: 'passage-1', text: 'Alice is named.' }],
      history: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
      ],
    });
    expect(ask).toEqual({ answer: 'Alice is named.', citations: ['passage-1'] });
    expect(seen[0]?.url).toBe('/chat/completions');
    expect(seen[0]?.auth).toBe('Bearer test-key');
    expect(seen[0]?.body).toContain('Conversation so far');
    expect(seen[0]?.body).toContain('[passage-1] Alice is named.');

    const single = await (proposer as NonNullable<typeof proposer>)({
      question: 'Again?',
      passages: [{ id: 'passage-1', text: 'Alice is named.' }],
    });
    expect(single).toEqual({ answer: 'Alice again.', citations: ['passage-1'] });
    expect(seen[1]?.body).not.toContain('Conversation so far');

    for (const bad of [
      '{"answer":"","citations":["passage-1"]}',
      '{"answer":"x","citations":[1]}',
      'not json',
    ]) {
      expect(typeof bad).toBe('string');
      await expect(
        (proposer as NonNullable<typeof proposer>)({ question: 'Q', passages: [] }),
      ).rejects.toThrow();
    }
  });

  it('answers multi-turn /api/ask through the configured proposer and refuses bad bodies', async () => {
    const server = await serve({
      DEEPSEEK_API_KEY: undefined,
    });
    const payload = {
      question: 'Who is Alice?',
      passages: [{ id: 'passage-1', text: 'Alice is named Alice.' }],
    };
    const unavailable = await fetch(`${server.url}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(unavailable.status).toBe(503);

    const root = mkdtempSync(join(tmpdir(), 'cortex-ask-'));
    roots.push(root);
    const configured = await startPlaygroundServer({
      tiles: [tile()],
      approvalKey: 'ask-key',
      store: openQueueFile(join(root, 'queue.json')),
      env: {},
      proposer: async (request) => ({
        answer: `answer for ${request.question} (${String(request.history?.length ?? 0)})`,
        citations: [request.passages[0]?.id ?? 'missing'],
      }),
    });
    servers.push(configured);

    const first = await fetch(`${configured.url}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      ask: { answer: string; citations: string[]; history: { role: string; content: string }[] };
    };
    expect(firstBody.ask.answer).toBe('answer for Who is Alice? (0)');
    expect(firstBody.ask.citations).toEqual(['passage-1']);
    expect(firstBody.ask.history).toHaveLength(2);

    const filtered = await fetch(`${configured.url}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question: 'Who is Alice?',
        passages: [
          { id: 'p-v1', text: 'Alice is named Alice in the first version.', version: 'v1' },
          { id: 'p-v2', text: 'Alice is named Alice in the second version.', version: 'v2' },
        ],
        version: 'v2',
      }),
    });
    expect(filtered.status).toBe(200);
    const filteredBody = (await filtered.json()) as { ask: { citations: string[] } };
    expect(filteredBody.ask.citations).toEqual(['p-v2']);

    const followUp = await fetch(`${configured.url}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...payload, history: firstBody.ask.history }),
    });
    expect(followUp.status).toBe(200);
    expect(((await followUp.json()) as { ask: { answer: string } }).ask.answer).toContain('(2)');

    const noMatch = await fetch(`${configured.url}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question: 'zzzz',
        passages: [{ id: 'p', text: 'abc' }],
      }),
    });
    expect(noMatch.status).toBe(422);

    const badBodies: unknown[] = [
      [],
      { question: '  ', passages: [] },
      { question: 'q', passages: 'x' },
      { question: 'q', passages: [{}] },
      { question: 'q', passages: [{ id: 'p', text: 't' }], history: 'x' },
      { question: 'q', passages: [{ id: 'p', text: 't' }], history: [{}] },
      { question: 'q', passages: [{ id: 'p', text: 't' }], version: '' },
      { question: 'q', passages: [{ id: 'p', text: 't', version: 5 }] },
    ];
    for (const body of badBodies) {
      const response = await fetch(`${configured.url}/api/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }

    const failingRoot = mkdtempSync(join(tmpdir(), 'cortex-ask-fail-'));
    roots.push(failingRoot);
    const failing = await startPlaygroundServer({
      tiles: [tile()],
      approvalKey: 'ask-key',
      store: openQueueFile(join(failingRoot, 'queue.json')),
      env: {},
      proposer: async () => {
        throw new Error('boom');
      },
    });
    servers.push(failing);
    const errored = await fetch(`${failing.url}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(errored.status).toBe(502);

    const badCiteRoot = mkdtempSync(join(tmpdir(), 'cortex-ask-cite-'));
    roots.push(badCiteRoot);
    const badCite = await startPlaygroundServer({
      tiles: [tile()],
      approvalKey: 'ask-key',
      store: openQueueFile(join(badCiteRoot, 'queue.json')),
      env: {},
      proposer: async () => ({ answer: 'x', citations: ['unknown'] }),
    });
    servers.push(badCite);
    const refusedAnswer = await fetch(`${badCite.url}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(refusedAnswer.status).toBe(422);
    expect(await refusedAnswer.json()).toMatchObject({
      error: expect.stringContaining('answer refused: unknown-citation'),
    });
  });
});
