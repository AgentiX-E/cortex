/**
 * The question and reasoning page routes over a real socket: the no-script forms, a question
 * answered from pasted passages with named and numbered lines, an uploaded passage file, a corpus
 * in Markdown, CSV or Turtle decoded into chunks and cited as `chunk:<id>` with its reading drawn
 * above the question, pasted passages ahead of chunk passages on a tie, the no-passages outcome,
 * a blank-question refusal, the corpus refusals, an ontology document pasted and uploaded, and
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
    expect(questionHtml).toContain('name="corpus"');
    expect(questionHtml).toContain('chunk:&lt;chunk id&gt;');
    expect(questionHtml).not.toContain('<script');

    const reasoningForm = await fetch(`${server.url}/reasoning`);
    expect(reasoningForm.status).toBe(200);
    const reasoningHtml = await reasoningForm.text();
    expect(reasoningHtml).toContain(
      '<form method="post" action="/reasoning" enctype="multipart/form-data">',
    );
    expect(reasoningHtml).toContain('name="document"');
    expect(reasoningHtml).toContain('name="file"');
    expect(reasoningHtml).toContain('name="ontology"');
    expect(reasoningHtml).toContain('OWL Functional');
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
    expect(html).toContain('<section class="pg-evidence">');
    expect(html).toContain('<p class="pg-evidence-id"><code>cache</code></p>');
    expect(html).toContain('<mark class="pg-evidence-mark">The cache keeps hot entries.</mark>');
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

  it('imports an uploaded RDF/OWL ontology, prints its summary and reasons over it', async () => {
    const server = await serve();
    const turtle = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Animals a owl:Ontology .
ex:Animal a owl:Class .
ex:Dog a owl:Class ; rdfs:subClassOf ex:Animal .
ex:Owner a owl:Class ; rdfs:subClassOf ex:Agent .
ex:name a owl:DatatypeProperty ; rdfs:domain ex:Animal ; rdfs:range xsd:string .
ex:loose a owl:ObjectProperty ; rdfs:domain ex:Owner .
`;
    const response = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('document', ''), rawPart('ontology', turtle, 'animals.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>Ontology reasoning</h1>');
    expect(html).toContain('class="pg-source"');
    expect(html).toContain('<h2>Imported ontology</h2>');
    expect(html).toContain(
      '<span class="pg-metric-label">format</span><strong class="pg-metric-value">turtle</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">dropped properties</span><strong class="pg-metric-value">1</strong>',
    );
    expect(html).toContain('<span class="pg-metric-label">ontology</span>');
    expect(html).toContain('http://example.org/Animals');
    expect(html).toContain('<code>http://example.org/Dog</code>');
    expect(html).toContain('http://example.org/Animal');
    expect(html).toContain('<li class="pg-property"><code>http://example.org/name</code>');
    expect(html).toContain('Undeclared references: http://example.org/Agent');
    expect(html).not.toContain('<script');
  });

  it('accepts OWL Functional and RDF/XML ontology uploads through the same field', async () => {
    const server = await serve();
    const functional = `Prefix(:=<http://example.org/>)
Prefix(owl:=<http://www.w3.org/2002/07/owl#>)
Prefix(rdfs:=<http://www.w3.org/2000/01/rdf-schema#>)
Ontology(<http://example.org/animals>
 Declaration(Class(:Animal))
 Declaration(Class(:Dog))
 SubClassOf(:Dog :Animal)
 Declaration(ObjectProperty(:hasPet))
 ObjectPropertyDomain(:hasPet :Dog)
 ObjectPropertyRange(:hasPet :Animal)
)
`;
    const ofn = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', functional, 'animals.ofn')),
    );
    expect(ofn.status).toBe(200);
    const ofnHtml = await ofn.text();
    expect(ofnHtml).toContain(
      '<span class="pg-metric-label">format</span><strong class="pg-metric-value">owl-functional</strong>',
    );
    expect(ofnHtml).toContain('<code>http://example.org/Dog</code>');

    const rdfxml = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
         xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
         xmlns:owl="http://www.w3.org/2002/07/owl#">
  <owl:Class rdf:about="http://example.org/Dog">
    <rdfs:subClassOf rdf:resource="http://example.org/Animal"/>
  </owl:Class>
  <owl:Class rdf:about="http://example.org/Animal"/>
</rdf:RDF>
`;
    const xml = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', rdfxml, 'animals.rdf')),
    );
    expect(xml.status).toBe(200);
    const xmlHtml = await xml.text();
    expect(xmlHtml).toContain(
      '<span class="pg-metric-label">format</span><strong class="pg-metric-value">rdfxml</strong>',
    );
    expect(xmlHtml).toContain('<code>http://example.org/Dog</code>');
  });

  it('reasons over equivalent, disjoint and sub-property axioms from an ontology upload', async () => {
    const server = await serve();
    const turtle = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Person a owl:Class .
ex:Human a owl:Class ; owl:equivalentClass ex:Person .
ex:Alien a owl:Class ; owl:disjointWith ex:Human ; rdfs:subClassOf ex:Person, ex:Human .
ex:name a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:string .
ex:fullName a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:string ; rdfs:subPropertyOf ex:name .
`;
    const response = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('document', ''), rawPart('ontology', turtle, 'aliens.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<span class="pg-equivalents">≡ http://example.org/Human</span>');
    expect(html).toContain('<span class="pg-super-properties">⊑ http://example.org/name</span>');
    expect(html).toContain(
      '<li class="pg-contradiction"><code>http://example.org/Alien</code> is both ' +
        '<code>http://example.org/Alien</code> and <code>http://example.org/Human</code></li>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">equivalents</span><strong class="pg-metric-value">1</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">contradictions</span><strong class="pg-metric-value">1</strong>',
    );
    expect(html).toContain('<span class="pg-badge pg-badge-gap">contradicted</span>');
    expect(html).not.toContain('<script');
  });

  it('refuses an ambiguous, repeated, undecodable or classless ontology upload', async () => {
    const server = await serve();
    const ambiguous = await postRaw(
      `${server.url}/reasoning`,
      rawForm(
        rawPart('document', DOCUMENT),
        rawPart('ontology', '@prefix ex: <http://example.org/> .\n', 'animals.ttl'),
      ),
    );
    expect(ambiguous.status).toBe(400);
    expect(((await ambiguous.json()) as { error: string }).error).toContain('not both');

    const repeated = await postRaw(
      `${server.url}/reasoning`,
      rawForm(
        rawPart('ontology', '@prefix ex: <http://example.org/> .\n', 'one.ttl'),
        rawPart('ontology', '@prefix ex: <http://example.org/> .\n', 'two.ttl'),
      ),
    );
    expect(repeated.status).toBe(400);
    expect(((await repeated.json()) as { error: string }).error).toContain(
      'more than one ontology',
    );

    const undecodable = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', '', 'empty.ttl')),
    );
    expect(undecodable.status).toBe(400);
    expect(((await undecodable.json()) as { error: string }).error).toContain(
      'the ontology was refused',
    );

    const notTriples = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', '# Notes\n\nNothing here.\n', 'notes.md')),
    );
    expect(notTriples.status).toBe(400);
    expect(((await notTriples.json()) as { error: string }).error).toContain('no-triples');

    const classless = await postRaw(
      `${server.url}/reasoning`,
      rawForm(
        rawPart(
          'ontology',
          '@prefix ex: <http://example.org/> .\n@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\nex:a rdfs:label "alpha" .\n',
          'data.ttl',
        ),
      ),
    );
    expect(classless.status).toBe(400);
    expect(((await classless.json()) as { error: string }).error).toContain('no-classes');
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

  it('answers from a decoded corpus and cites the chunk the answer came from', async () => {
    const server = await serve();
    const corpus =
      '# Cache\n\nThe cache keeps hot entries.\n\n## Archive\n\nArchive notes run at noon.\n';
    const response = await postRaw(
      `${server.url}/qa`,
      rawForm(
        rawPart('question', 'what keeps hot entries?'),
        rawPart('corpus', corpus, 'guide.md'),
      ),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<p class="pg-answer">The cache keeps hot entries.</p>');
    expect(html).toContain('<p class="pg-citations">Citations: <code>chunk:section-0</code></p>');
    expect(html).toContain('<p class="pg-evidence-id"><code>chunk:section-0</code></p>');
    expect(html).toContain('<mark class="pg-evidence-mark">The cache keeps hot entries.</mark>');
    expect(html).toContain('<li class="pg-hit"><code>chunk:section-0</code>');
    expect(html).toContain('class="pg-corpus"');
    expect(html).toContain('<h2>Chunks</h2>');
    expect(html).toContain(
      '<span class="pg-metric-label">format</span><strong class="pg-metric-value">markdown</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">chunks</span><strong class="pg-metric-value">2</strong>',
    );
    expect(html).not.toContain('<script');
  });

  it('keeps pasted passages ahead of corpus chunks on a tied score', async () => {
    const server = await serve();
    const response = await postRaw(
      `${server.url}/qa`,
      rawForm(
        rawPart('question', 'turbo marker'),
        rawPart('passages', 'note: Turbo marker in the pasted line.'),
        rawPart('corpus', '# Note\n\nTurbo marker in the corpus chunk.\n', 'tie.md'),
      ),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<p class="pg-answer">Turbo marker in the pasted line.</p>');
    expect(html).toContain(
      '<p class="pg-citations">Citations: <code>note</code>, <code>chunk:section-0</code></p>',
    );
  });

  it('answers from a CSV or Turtle corpus through the same route', async () => {
    const server = await serve();
    const csv = await postRaw(
      `${server.url}/qa`,
      rawForm(rawPart('question', 'alice'), rawPart('corpus', 'name,qty\nalice,1\n', 'rows.csv')),
    );
    expect(csv.status).toBe(200);
    const csvHtml = await csv.text();
    expect(csvHtml).toContain('<p class="pg-answer">alice,1</p>');
    expect(csvHtml).toContain('<p class="pg-citations">Citations: <code>chunk:row-2</code></p>');
    expect(csvHtml).toContain(
      '<span class="pg-metric-label">format</span><strong class="pg-metric-value">csv</strong>',
    );

    const ttl = await postRaw(
      `${server.url}/qa`,
      rawForm(
        rawPart('question', 'hot cache'),
        rawPart(
          'corpus',
          '@prefix ex: <http://example.org/> .\nex:a ex:b "hot cache" .\n',
          'graph.ttl',
        ),
      ),
    );
    expect(ttl.status).toBe(200);
    const ttlHtml = await ttl.text();
    expect(ttlHtml).toContain('<p class="pg-answer">ex:a ex:b');
    expect(ttlHtml).toContain('<code>chunk:triple-1</code>');
    expect(ttlHtml).toContain('turtle');
  });

  it('refuses a corpus that does not decode and a repeated corpus field', async () => {
    const server = await serve();
    const refused = await postRaw(
      `${server.url}/qa`,
      rawForm(rawPart('question', 'anything?'), rawPart('corpus', '', 'empty.md')),
    );
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain('did not decode');

    const repeated = await postRaw(
      `${server.url}/qa`,
      rawForm(
        rawPart('question', 'anything?'),
        rawPart('corpus', '# A\n\nAlpha.\n', 'one.md'),
        rawPart('corpus', '# B\n\nBeta.\n', 'two.md'),
      ),
    );
    expect(repeated.status).toBe(400);
    expect(((await repeated.json()) as { error: string }).error).toContain('more than one corpus');
  });

  it('offers the version fields and filters pasted and file passages by declared version', async () => {
    const server = await serve();
    const form = await (await fetch(`${server.url}/qa`)).text();
    expect(form).toContain('name="version"');
    expect(form).toContain('name="corpus_version"');
    expect(form).toContain('id@version:');

    const pasted = await postRaw(
      `${server.url}/qa`,
      rawForm(
        rawPart('question', 'what is the quota?'),
        rawPart(
          'passages',
          'spec@v2: The quota is 20.\nspec@v1: The quota is 10.\nUnlabelled note about the quota.',
        ),
        rawPart('version', 'v2'),
      ),
    );
    expect(pasted.status).toBe(200);
    const pastedHtml = await pasted.text();
    expect(pastedHtml).toContain('<p class="pg-answer">The quota is 20.</p>');
    expect(pastedHtml).toContain('<p class="pg-citations">Citations: <code>spec</code></p>');
    expect(pastedHtml).toContain(
      '<p class="pg-version">Version filter: <code>v2</code> (1 of 3 passages kept)</p>',
    );
    expect(pastedHtml).not.toContain('The quota is 10.');

    const uploaded = await postRaw(
      `${server.url}/qa`,
      rawForm(
        rawPart('question', 'orbit marker'),
        rawPart(
          'file',
          '@r1: Orbit marker in the labelled line.\nOrbit marker unlabelled.\n',
          'notes.txt',
        ),
        rawPart('version', 'r1'),
      ),
    );
    expect(uploaded.status).toBe(200);
    const fileHtml = await uploaded.text();
    expect(fileHtml).toContain('<p class="pg-answer">Orbit marker in the labelled line.</p>');
    expect(fileHtml).toContain('<li class="pg-hit"><code>file-1</code>');
    expect(fileHtml).toContain('(1 of 2 passages kept)');
  });

  it('labels corpus chunks with corpus_version and names a filter that kept nothing', async () => {
    const server = await serve();
    const corpus =
      '# Cache\n\nThe cache keeps hot entries.\n\n## Archive\n\nArchive notes run at noon.\n';
    const labelled = await postRaw(
      `${server.url}/qa`,
      rawForm(
        rawPart('question', 'what keeps hot entries?'),
        rawPart('corpus', corpus, 'guide.md'),
        rawPart('corpus_version', 'r2'),
        rawPart('version', 'r2'),
      ),
    );
    expect(labelled.status).toBe(200);
    const labelledHtml = await labelled.text();
    expect(labelledHtml).toContain('<p class="pg-answer">The cache keeps hot entries.</p>');
    expect(labelledHtml).toContain('<code>chunk:section-0</code>');
    expect(labelledHtml).toContain('Version filter: <code>r2</code> (2 of 2 passages kept)');

    const empty = await postRaw(
      `${server.url}/qa`,
      rawForm(
        rawPart('question', 'what keeps hot entries?'),
        rawPart('passages', 'note: The cache keeps hot entries.'),
        rawPart('version', 'r3'),
      ),
    );
    expect(empty.status).toBe(200);
    const emptyHtml = await empty.text();
    expect(emptyHtml).toContain('Version filter: <code>r3</code> (0 of 1 passages kept)');
    expect(emptyHtml).toContain('No passage carries version <code>r3</code>.');
  });
});

describe('reasoning route class expressions', () => {
  it('imports an ontology with class expressions and prints their definitions', async () => {
    const server = await serve();
    const turtle = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Animal a owl:Class .
ex:Robot a owl:Class .
ex:RoboticAnimal a owl:Class ; owl:equivalentClass [ a owl:Class ; owl:intersectionOf ( ex:Animal ex:Robot ) ] .
`;
    const response = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', turtle, 'expressions.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(
      '<span class="pg-metric-label">expressions</span><strong class="pg-metric-value">1</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">ignored</span><strong class="pg-metric-value">0</strong>',
    );
    expect(html).toContain(
      '<span class="pg-definition">(http://example.org/Animal ⊓ http://example.org/Robot)</span>',
    );
    expect(html).toContain(
      '<li class="pg-class"><code>http://example.org/RoboticAnimal</code> ' +
        '<span class="pg-ancestors">http://example.org/Animal → http://example.org/Robot</span>',
    );
    expect(html).not.toContain('<script');
  });

  it('imports property chains and individuals and prints the individuals with their chain', async () => {
    const server = await serve();
    const turtle = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:parentOf a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:grandparentOf a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ;
  owl:propertyChainAxiom ( ex:parentOf ex:parentOf ) .
ex:alice a ex:Person ; ex:parentOf ex:bob .
ex:bob a ex:Person ; ex:parentOf ex:carol .
ex:carol a ex:Person .
`;
    const response = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', turtle, 'family.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(
      '<span class="pg-metric-label">individuals</span><strong class="pg-metric-value">3</strong>',
    );
    expect(html).toContain(
      '<span class="pg-chain">∘ http://example.org/parentOf http://example.org/parentOf</span>',
    );
    expect(html).toContain(
      '<li class="pg-individual"><code>http://example.org/alice</code> ' +
        '<span class="pg-types">http://example.org/Person</span> ' +
        '<span class="pg-facts">http://example.org/parentOf → http://example.org/bob</span> ' +
        '<span class="pg-inferred-facts">⊨ http://example.org/grandparentOf → http://example.org/carol</span></li>',
    );
    expect(html).not.toContain('<script');
  });

  it('imports sameAs and AllDifferent triples and prints the equality links', async () => {
    const server = await serve();
    const turtle = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:parentOf a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:alice a ex:Person ; ex:parentOf ex:bob ; owl:sameAs ex:alice2 .
ex:alice2 a ex:Person .
_:d a owl:AllDifferent ; owl:members ( ex:bob ex:carol ) .
`;
    const response = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', turtle, 'equality.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(
      '<span class="pg-metric-label">individuals</span><strong class="pg-metric-value">4</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">ignored</span><strong class="pg-metric-value">0</strong>',
    );
    expect(html).toContain(
      '<li class="pg-individual"><code>http://example.org/alice</code> ' +
        '<span class="pg-same-as">≡ http://example.org/alice2</span> ' +
        '<span class="pg-types">http://example.org/Person</span> ' +
        '<span class="pg-facts">http://example.org/parentOf → http://example.org/bob</span></li>',
    );
    expect(html).toContain(
      '<li class="pg-individual"><code>http://example.org/bob</code> ' +
        '<span class="pg-different-from">≠ http://example.org/carol</span> ' +
        '<span class="pg-inferred-types">⊨ http://example.org/Person</span></li>',
    );
    expect(html).not.toContain('<script');
  });

  it('imports a functional property and a class key and prints the derived equality', async () => {
    const server = await serve();
    const turtle = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class ; owl:hasKey ( ex:email ) .
ex:email a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Mail .
ex:owns a owl:ObjectProperty , owl:FunctionalProperty ; rdfs:domain ex:Person ; rdfs:range ex:Car .
ex:alice a ex:Person ; ex:owns ex:c1 , ex:c2 ; ex:email ex:m1 .
ex:bob a ex:Person ; ex:email ex:m1 .
ex:c1 a ex:Car .
ex:c2 a ex:Car .
`;
    const response = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', turtle, 'keys.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<span class="pg-has-key">key http://example.org/email</span>');
    expect(html).toContain('<span class="pg-functional">functional</span>');
    expect(html).toContain(
      '<li class="pg-inferred-equality"><code>http://example.org/c1</code> and ' +
        '<code>http://example.org/c2</code> are the same by <code>prp-fp</code> on ' +
        '<code>http://example.org/owns</code></li>',
    );
    expect(html).toContain(
      '<li class="pg-inferred-equality"><code>http://example.org/alice</code> and ' +
        '<code>http://example.org/bob</code> are the same by <code>prp-key</code> on ' +
        '<code>http://example.org/Person</code></li>',
    );
    expect(html).not.toContain('<script');
  });

  it('imports inverse and disjoint properties and prints the clash they cause', async () => {
    const server = await serve();
    const turtle = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:parentOf a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; owl:inverseOf ex:childOf .
ex:childOf a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:friendOf a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; owl:propertyDisjointWith ex:parentOf .
ex:alice a ex:Person ; ex:parentOf ex:bob ; ex:friendOf ex:bob .
ex:bob a ex:Person .
`;
    const response = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', turtle, 'inverse.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(
      '<span class="pg-metric-label">property clashes</span><strong class="pg-metric-value">1</strong>',
    );
    expect(html).toContain('<span class="pg-inverse-of">inverse http://example.org/childOf</span>');
    expect(html).toContain(
      '<span class="pg-disjoint-with">disjoint http://example.org/parentOf</span>',
    );
    expect(html).toContain(
      '<li class="pg-property-clash"><code>http://example.org/alice</code> and ' +
        '<code>http://example.org/bob</code> are related by both ' +
        '<code>http://example.org/friendOf</code> and <code>http://example.org/parentOf</code>, ' +
        'which are disjoint properties</li>',
    );
    expect(html).toContain(
      '<span class="pg-inferred-facts">⊨ http://example.org/childOf → http://example.org/alice</span>',
    );
    expect(html).not.toContain('<script');
  });

  it('imports symmetric, transitive, asymmetric and irreflexive properties and prints their violations', async () => {
    const server = await serve();
    const turtle = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:parent a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; a owl:TransitiveProperty .
ex:friend a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; a owl:SymmetricProperty .
ex:enemy a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; a owl:AsymmetricProperty .
ex:strictSibling a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; a owl:IrreflexiveProperty .
ex:ann a ex:Person ; ex:parent ex:bob ; ex:friend ex:bob ; ex:enemy ex:bob ; ex:strictSibling ex:ann .
ex:bob a ex:Person ; ex:parent ex:cat ; ex:friend ex:cat ; ex:enemy ex:ann .
ex:cat a ex:Person .
`;
    const response = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', turtle, 'characteristics.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(
      '<span class="pg-metric-label">property violations</span><strong class="pg-metric-value">2</strong>',
    );
    expect(html).toContain('<span class="pg-transitive">transitive</span>');
    expect(html).toContain('<span class="pg-symmetric">symmetric</span>');
    expect(html).toContain('<span class="pg-asymmetric">asymmetric</span>');
    expect(html).toContain('<span class="pg-irreflexive">irreflexive</span>');
    expect(html).toContain(
      '<li class="pg-property-violation"><code>http://example.org/ann</code> and ' +
        '<code>http://example.org/bob</code> are related by <code>http://example.org/enemy</code> ' +
        'in both directions, which is asymmetric</li>',
    );
    expect(html).toContain(
      '<li class="pg-property-violation"><code>http://example.org/ann</code> and ' +
        '<code>http://example.org/ann</code> are related by ' +
        '<code>http://example.org/strictSibling</code>, which is irreflexive</li>',
    );
    expect(html).toContain(
      '<span class="pg-inferred-facts">⊨ http://example.org/parent → http://example.org/cat</span>',
    );
    expect(html).not.toContain('<script');
  });

  it('imports equivalent properties and negative assertions and prints the denial it contradicts', async () => {
    const server = await serve();
    const turtle = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:parent a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; owl:equivalentProperty ex:ancestor .
ex:ancestor a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:ann a ex:Person ; ex:parent ex:bob .
ex:bob a ex:Person .
ex:cat a ex:Person .
_:n a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:ann ; owl:assertionProperty ex:ancestor ; owl:targetIndividual ex:bob .
_:m a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:ann ; owl:assertionProperty ex:ancestor ; owl:targetIndividual ex:cat .
`;
    const response = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', turtle, 'equivalent-negative.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(
      '<span class="pg-metric-label">property violations</span><strong class="pg-metric-value">1</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">negative assertions</span><strong class="pg-metric-value">2</strong>',
    );
    expect(html).toContain(
      '<span class="pg-equivalent-property">equivalent http://example.org/ancestor</span>',
    );
    expect(html).toContain(
      '<li class="pg-property-violation"><code>http://example.org/ann</code> and ' +
        '<code>http://example.org/bob</code> are related by ' +
        '<code>http://example.org/ancestor</code>, which a negative property assertion denies</li>',
    );
    expect(html).toContain(
      '<li class="pg-negative-assertion"><code>http://example.org/ann</code> ' +
        '<code>http://example.org/ancestor</code> <code>http://example.org/bob</code> is denied</li>',
    );
    expect(html).toContain(
      '<li class="pg-negative-assertion"><code>http://example.org/ann</code> ' +
        '<code>http://example.org/ancestor</code> <code>http://example.org/cat</code> is denied</li>',
    );
    expect(html).not.toContain('<script');
  });
  it('imports property restrictions and prints their definitions and derived facts', async () => {
    const server = await serve();
    const turtle = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:hasChild a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:Parent a owl:Class ; owl:equivalentClass [ a owl:Restriction ; owl:onProperty ex:hasChild ; owl:someValuesFrom ex:Person ] .
ex:Fixed a owl:Class ; rdfs:subClassOf [ a owl:Restriction ; owl:onProperty ex:hasChild ; owl:hasValue ex:bob ] .
ex:ann a ex:Person ; ex:hasChild ex:bob .
ex:bob a ex:Person .
ex:carol a ex:Fixed .
`;
    const response = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', turtle, 'restrictions.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(
      '<span class="pg-metric-label">restrictions</span><strong class="pg-metric-value">2</strong>',
    );
    expect(html).toContain(
      '<span class="pg-definition">∃http://example.org/hasChild.http://example.org/Person</span>',
    );
    expect(html).toContain(
      '<span class="pg-inferred-facts">⊨ http://example.org/hasChild → http://example.org/bob</span>',
    );
    expect(html).not.toContain('<script');
  });

  it('imports cardinality restrictions and enumerations and prints their clashes', async () => {
    const server = await serve();
    const turtle = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:Color a owl:Class ; owl:oneOf ( ex:red ex:green ) .
ex:hasFriend a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:Only a owl:Class ; owl:equivalentClass [ a owl:Restriction ; owl:onProperty ex:hasFriend ; owl:maxCardinality 1 ] .
ex:None a owl:Class ; owl:equivalentClass [ a owl:Restriction ; owl:onProperty ex:hasFriend ; owl:maxCardinality 0 ] .
ex:ann a ex:Person, ex:Only ; ex:hasFriend ex:bob, ex:carol .
ex:solo a ex:None ; ex:hasFriend ex:bob .
ex:bob a ex:Person .
ex:carol a ex:Person .
`;
    const response = await postRaw(
      `${server.url}/reasoning`,
      rawForm(rawPart('ontology', turtle, 'cardinality.ttl')),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(
      '<span class="pg-metric-label">restrictions</span><strong class="pg-metric-value">2</strong>',
    );
    expect(html).toContain(
      '<span class="pg-metric-label">cardinality clashes</span><strong class="pg-metric-value">1</strong>',
    );
    expect(html).toContain('<span class="pg-definition">≤0 http://example.org/hasFriend</span>');
    expect(html).toContain(
      '<span class="pg-definition">{http://example.org/green, http://example.org/red}</span>',
    );
    expect(html).toContain(
      '<li class="pg-cardinality-clash"><code>http://example.org/solo</code> belongs to <code>expr:maxCardinality(http://example.org/hasFriend, 0)</code>, which allows no <code>http://example.org/hasFriend</code> value, yet has <code>http://example.org/bob</code></li>',
    );
    expect(html).toContain(
      '<li class="pg-inferred-equality"><code>http://example.org/bob</code> and <code>http://example.org/carol</code> are the same by <code>cls-maxc2</code> on <code>expr:maxCardinality(http://example.org/hasFriend, 1)</code></li>',
    );
    expect(html).not.toContain('<script');
  });
});
