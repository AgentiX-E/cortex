#!/usr/bin/env node
/**
 * Ontology independence: four checks that make "no ontology database" a property, not a promise.
 *
 *     node tools/ontology-independence.mjs            # check, exit 1 on any problem
 *     node tools/ontology-independence.mjs --write    # regenerate the capability table in the doc
 *     node tools/ontology-independence.mjs --json     # machine-readable report
 *     node tools/ontology-independence.mjs --self-test
 *
 * ## The four checks, and the failure each one is aimed at
 *
 * 1. **Closure walk.** No file under `packages/cortex-core/src/ontology/` may import a `node:`
 *    builtin, a network client, a database driver, or this repository's storage package; none may
 *    read the environment, the clock or a random source; and no local import may leave the layer
 *    except the one pinned edge (`cache/sha256.js`), so the signature code borrows a digest instead
 *    of reimplementing one without turning that into a licence for a second dependency. A layer that can reach any of those is
 *    a layer that needs one of them somewhere, and the claim "works with no database" becomes a
 *    claim about the deployment rather than about the code.
 * 2. **Reverse dependency.** Nothing outside the layer may import it, except the one product surface
 *    in `cortex-memory/src/ontology.ts`. This is the check for requirement 3 — every non-ontology
 *    feature keeps working when the layer is absent — and it fails the moment a read path grows an
 *    `import` of the shapes validator "just for validation".
 * 3. **No-store run.** The compiled layer is imported and driven end to end — compile, validate,
 *    score, infer, export — with no adapter, no storage and no environment. If any of the above
 *    checks passed while the layer still needed something, this one throws.
 * 4. **Inventory integrity and document drift.** `validateCapabilities()` must be empty, and the
 *    capability table in `docs/ONTOLOGY-KERNEL.md` must equal the table rendered from the code. A
 *    row in the document without a row in the code is the failure this repository has already paid
 *    for once.
 *
 * `--self-test` mutates a copy of each subject and asserts the corresponding check fails. A guard
 * that has never been seen failing is indistinguishable from a guard that cannot fail.
 */

import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

const ONTOLOGY_DIR = join('packages', 'cortex-core', 'src', 'ontology');
const MEMORY_SURFACE = join('packages', 'cortex-memory', 'src', 'ontology.ts');
const DOC = join('docs', 'ONTOLOGY-KERNEL.md');
const BEGIN = '<!-- ontology-capabilities:begin -->';
const END = '<!-- ontology-capabilities:end -->';

/** Specifiers the layer may never reach. Matched against the bare specifier. */
const FORBIDDEN_SPECIFIERS = [
  /^node:/,
  /^fs$/,
  /^path$/,
  /^os$/,
  /^http$/,
  /^https$/,
  /^net$/,
  /^tls$/,
  /^dns$/,
  /^child_process$/,
  /^pg$/,
  /^pg-/,
  /^better-sqlite3$/,
  /^mongodb$/,
  /^ioredis$/,
  /^neo4j-driver$/,
  /^@agentix-e\/cortex-storage/,
  /^@agentix-e\/cortex-memory/,
];

/** Constructs that are I/O or non-determinism wearing a function's clothes. */
const FORBIDDEN_CONSTRUCTS = [
  ['process.env', /process\s*\.\s*env/],
  ['Date.now', /Date\s*\.\s*now\s*\(/],
  ['new Date', /new\s+Date\s*\(/],
  ['Math.random', /Math\s*\.\s*random\s*\(/],
  ['setTimeout', /setTimeout\s*\(/],
  ['setInterval', /setInterval\s*\(/],
  ['fetch', /(?<![.\w])fetch\s*\(/],
  ['performance.now', /performance\s*\.\s*now\s*\(/],
];

function walk(root, dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === '__tests__' || entry === 'node_modules') continue;
      walk(root, full, out);
    } else if (entry.endsWith('.ts')) {
      out.push({
        path: full,
        relative: relative(root, full).split(sep).join('/'),
        text: readFileSync(full, 'utf8'),
      });
    }
  }
  return out;
}

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function specifiersOf(text) {
  const found = [];
  const pattern = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)(['"])([^'"]+)\1/g;
  let match = pattern.exec(text);
  while (match !== null) {
    found.push(match[2]);
    match = pattern.exec(text);
  }
  return found;
}

/**
 * The local edges out of the layer, and why they are pinned decisions rather than exceptions.
 *
 * `compliance.ts` signs evidence, and a signature is HMAC over a digest: it needs SHA-256 over bytes.
 * `cache/sha256.ts` already implements it as a pure function with a differential test against
 * `node:crypto`, so importing it is the borrowing this repository prefers to reimplementation. The
 * cost is that the layer is no longer import-closed by construction -- which is why the edge is
 * pinned to a path instead of allowed by a prefix: a second such import fails, and the failure names
 * the file that would have to argue for it.
 *
 * The `text/` edges are two more, argued the same way. `text/tokenise.ts` is the pure tokeniser
 * (`learning/documents.ts` and `text/english.ts` both read it), and `text/english.ts` is the English
 * analysis (Porter stemming plus the 33-word list) that `learning/lexical.ts` and the memory
 * package's lexical channel (`SearchIndex`) both read. Both are pure deterministic functions of a
 * string with no I/O, no clock and no environment. Their home outside the layer is what lets the
 * product path import them without depending on the ontology layer -- the decoupling check 2 exists
 * to keep -- while the ontology keeps one implementation instead of a second copy. A fourth edge
 * still has to be argued here by path.
 */
const ALLOWED_LOCAL_EDGES = new Set([
  'packages/cortex-core/src/cache/sha256.js',
  'packages/cortex-core/src/text/tokenise.js',
  'packages/cortex-core/src/text/english.js',
]);

/** Check 1. */
export function closureProblems(files) {
  const problems = [];
  const layerPrefix = `${ONTOLOGY_DIR.split(sep).join('/')}/`;
  for (const file of files) {
    const code = stripComments(file.text);
    for (const specifier of specifiersOf(code)) {
      if (FORBIDDEN_SPECIFIERS.some((pattern) => pattern.test(specifier))) {
        problems.push(`${file.relative}: imports forbidden specifier "${specifier}"`);
      }
      if (specifier.startsWith('.')) {
        const target = posix.normalize(posix.join(posix.dirname(file.relative), specifier));
        if (!target.startsWith(layerPrefix) && !ALLOWED_LOCAL_EDGES.has(target)) {
          problems.push(
            `${file.relative}: imports "${specifier}", which leaves the layer (${target}); the only local edge allowed is ${[...ALLOWED_LOCAL_EDGES].join(', ')}`,
          );
        }
      }
    }
    for (const [name, pattern] of FORBIDDEN_CONSTRUCTS) {
      if (pattern.test(code)) problems.push(`${file.relative}: reaches ${name}`);
    }
  }
  return problems;
}

/** Check 2. */
export function reverseDependencyProblems(root) {
  const problems = [];
  const guarded = [
    { dir: join(root, 'packages', 'cortex-core', 'src'), allow: [] },
    {
      dir: join(root, 'packages', 'cortex-memory', 'src'),
      // Three files, all deliberate: the surface itself, the package entry that re-exports it so
      // a consumer can reach it at all, and the answer-path envelope whose citation verification
      // calls the one verifier (`verifyCitation`) instead of keeping a second implementation. The
      // envelope imports only the pure citation primitives (no store, no session state), and the
      // decoupling the check protects -- product paths not depending on the ontology layer's gate
      // or journal -- is unchanged: no other file in the package imports the layer.
      allow: [
        'packages/cortex-memory/src/ontology.ts',
        'packages/cortex-memory/src/index.ts',
        'packages/cortex-memory/src/envelope.ts',
      ],
    },
    { dir: join(root, 'packages', 'cortex-ai', 'src'), allow: [] },
  ];
  for (const { dir, allow } of guarded) {
    for (const file of walk(root, dir)) {
      if (file.relative.includes('/ontology/')) continue;
      if (allow.includes(file.relative)) continue;
      for (const specifier of specifiersOf(stripComments(file.text))) {
        if (specifier.includes('ontology')) {
          problems.push(`${file.relative}: imports ${specifier}`);
        }
      }
    }
  }
  return problems;
}

/** Check 3. */
export async function noStoreRun(root) {
  const entry = join(root, 'packages', 'cortex-core', 'dist', 'ontology', 'index.js');
  const layer = await import(pathToFileURL(entry).href);
  const EX = 'https://example.test/';
  const document = {
    id: 'guard:run',
    classes: [{ id: `${EX}Person` }, { id: `${EX}Company` }],
    properties: [
      {
        id: `${EX}name`,
        kind: 'datatype',
        domain: `${EX}Person`,
        range: `${layer.XSD}string`,
        required: true,
      },
      { id: `${EX}employer`, kind: 'object', domain: `${EX}Person`, range: `${EX}Company` },
    ],
  };
  const compiled = layer.compileOntology(document);
  const data = [
    { s: layer.iri(`${EX}alice`), p: layer.iri(`${layer.RDF}type`), o: layer.iri(`${EX}Person`) },
    { s: layer.iri(`${EX}alice`), p: layer.iri(`${EX}name`), o: layer.literal('Alice') },
  ];
  const report = layer.validateShapes(data, compiled.shapes);
  const verdict = layer.compareReports(report, report);
  const closure = layer.materializeRl(data);
  const owl = layer.exportOWL(document);
  const shacl = layer.exportSHACL(document);
  const jsonld = layer.toJSONLD(document);
  // The learning path, driven end to end with no adapter, no network and no store: a corpus, a type
  // space, a reading rule, the lexical arm's own proposal, and the gate that re-reads its spans.
  const declared = layer.declareDocuments([{ id: 'guard:doc', text: 'Kinase is a enzyme.' }]);
  const space = layer.declareTypeSpace([
    { id: 'Enzyme', label: 'enzyme', cues: [{ kind: 'suffix', text: 'ase' }] },
  ]);
  const extracted = layer.extractCandidates(declared.documents, {
    stopwords: ['is', 'a'],
    minCount: 1,
    minCohesion: 0,
  });
  const typed = layer.assignTypes(
    space.space,
    extracted.candidates.map((one) => ({ key: one.key })),
  );
  const graph = layer.discoverEdges(
    declared.documents,
    typed.report.typed.map((one) => ({ key: one.key, type: one.type })),
    [{ id: 'kind-of', kind: 'subsumption', relation: 'rdfs:subClassOf', cues: ['is a'] }],
  );
  const learned = layer.admitLearning(layer.cueProposal(extracted.candidates, typed.report), {
    documents: declared.documents,
    typeSpace: space.space,
    graph: graph.graph,
  });
  const pairs = [];
  for (let at = 0; at < 9; at += 1) pairs.push({ baseline: false, feature: true });
  const paired = layer.admitPairedGate(pairs);
  // The evolution path, driven the same way: a publication walked to published and verified against
  // its own log, a tool surface rendered from one domain, and an attribution over the refusal that
  // surface produces. All three are pure functions of their arguments, so reaching anything outside
  // this file would throw rather than pass quietly.
  const submitted = layer.applyPublishDecision(
    layer.startPublish({ id: 'guard:onto', source: compiled.fingerprint }),
    { action: 'submit', actor: 'guard', note: 'guard run', source: compiled.fingerprint },
  );
  const approved = submitted.ok
    ? layer.applyPublishDecision(submitted.record, {
        action: 'approve',
        actor: 'guard',
        note: 'guard run',
        source: compiled.fingerprint,
      })
    : submitted;
  const publication = approved.ok ? layer.verifyPublishLog(approved.record) : approved;
  const published = layer.declareToolRegistry([
    {
      id: 'guard',
      description: 'the guard run',
      tools: [{ name: 'ping', parameters: [{ name: 'nonce', type: 'string', required: true }] }],
    },
  ]);
  const listing = published.ok ? layer.toolsOf(published.registry, 'guard') : published;
  const rendered = published.ok ? layer.renderToolList(listing) : '';
  const refused = published.ok
    ? layer.resolveToolCall(published.registry, 'guard', 'other')
    : published;
  const attributed = layer.attributeFailures(refused.ok ? [] : [refused.reason]);
  // The projection, traversal and alignment paths, driven the same way. A graph is projected from a
  // log and rebuilt from its own quads; a walk is capped at one hop; and an alignment is proposed and
  // reviewed without being merged. Each of the three would throw on a store, a clock or a network,
  // which is the property this file exists to keep.
  const edge = {
    s: layer.iri(`${EX}alice`),
    p: layer.iri(`${EX}employer`),
    o: layer.iri(`${EX}acme`),
  };
  const projected = layer.projectGraph([
    { op: 'assert', quad: edge },
    { op: 'assert', quad: edge },
  ]);
  const rebuilt = layer.projectGraph(projected.quads.map((quad) => ({ op: 'assert', quad })));
  const walk = layer.traverseTyped(document, { start: `${EX}Person`, hopCap: 1 });
  const partner = {
    id: 'guard:partner',
    classes: [{ id: `${EX}PartnerPerson`, label: 'Person' }],
    properties: [],
  };
  const proposed = layer.proposeAlignments(document, partner);
  const crossing = proposed.ok
    ? layer.alignmentCrossOver(document, partner, proposed.zone)
    : proposed;
  const reviewed = proposed.ok ? layer.checkAlignment(document, partner, proposed.zone) : proposed;

  const problems = [];
  if (!report.conforms) problems.push('conforming instance did not conform');
  if (!verdict.partial || !verdict.full) problems.push('a report did not score equal to itself');
  if (!closure.reachedFixpoint) problems.push('closure did not reach a fixpoint');
  if (owl.length === 0) problems.push('no OWL quads');
  if (shacl.length === 0) problems.push('no SHACL quads');
  if (jsonld.length === 0) problems.push('no JSON-LD');
  if (compiled.fingerprint !== layer.compileOntology(document).fingerprint) {
    problems.push('fingerprint is not stable across two compilations');
  }
  if (!learned.ok)
    problems.push(`the learning path refused its own lexical arm: ${learned.detail}`);
  if (learned.ok && learned.report.fabricated !== 0) problems.push('a term was fabricated');
  if (learned.ok && learned.report.terms.length === 0)
    problems.push('the lexical arm found no term');
  if (!paired.accepted)
    problems.push(`the paired gate refused nine gains and no loss: ${paired.reason}`);
  if (!publication.ok) problems.push('a publication that walked the legal path did not verify');
  if (rendered !== 'ping(nonce: string)') problems.push(`the tool surface rendered ${rendered}`);
  if (refused.ok) problems.push('a tool outside the domain resolved');
  if (attributed.dominant !== 'tool')
    problems.push('an unlisted tool was not attributed to the tool layer');
  if (attributed.unattributed.length > 0)
    problems.push('a core refusal code was left unattributed');
  if (projected.size !== 1) problems.push(`the projection holds ${projected.size} quads, not one`);
  if (!layer.sameProjection(projected, rebuilt))
    problems.push('discarding the projection and rebuilding it changed its signature');
  if (!walk.ok) problems.push(`the capped walk refused its own document: ${walk.reason}`);
  if (walk.ok && walk.traversal.paths.length !== 1)
    problems.push(`the capped walk returned ${walk.traversal.paths.length} paths, not one`);
  if (!proposed.ok) problems.push(`the alignment path refused two documents: ${proposed.reason}`);
  if (proposed.ok && proposed.zone.candidates.length === 0)
    problems.push('two documents with one shared label proposed nothing');
  if (proposed.ok && crossing.crossover !== 0)
    problems.push(`a fresh proposal crossed the boundary ${crossing.crossover} times`);
  if (proposed.ok && reviewed.violations.length > 0)
    problems.push('a proposal over two consistent documents reported a violation');
  return {
    problems,
    observations: {
      fingerprint: compiled.fingerprint,
      shapes: compiled.shapes.shapes.length,
      owlQuads: owl.length,
      shaclQuads: shacl.length,
      rlDerived: closure.derived.length,
      rlCoverage: `${closure.coverage.implemented}/${closure.coverage.declared}`,
      learnedTerms: learned.ok ? learned.report.terms.length : 0,
      pairedPValue: paired.pValue,
      publishedState: approved.ok ? approved.record.state : 'refused',
      publicationDecisions: publication.ok ? publication.decisions : 0,
      toolSurfaceLines: rendered === '' ? 0 : rendered.split('\n').length,
      graphQuads: projected.size,
      graphRebuilds: layer.sameProjection(projected, rebuilt),
      cappedWalkPaths: walk.ok ? walk.traversal.paths.length : 0,
      alignmentCandidates: proposed.ok ? proposed.zone.candidates.length : 0,
      alignmentCrossover: proposed.ok ? crossing.crossover : -1,
    },
  };
}

/** Check 4. */
export async function inventoryProblems(root) {
  const entry = join(root, 'packages', 'cortex-core', 'dist', 'ontology', 'index.js');
  const layer = await import(pathToFileURL(entry).href);
  const violations = layer.validateCapabilities();
  const problems = violations.map((violation) => `${violation.id}: ${violation.problem}`);
  return { problems, capabilities: layer.ONTOLOGY_CAPABILITIES, census: layer.capabilityCensus() };
}

/**
 * One Markdown cell.
 *
 * A cell is data, and a capability name is allowed to contain the delimiter: row `O-26` is named
 * "kind = fact | axiom", which is how it names its own two alternatives. Joined raw, that pipe
 * becomes a column boundary and the row grows a ninth cell against a header of eight, so every
 * column to its right belongs to the wrong heading -- and `docDrift` cannot see it, because the
 * generator is the only thing that ever wrote the block, so both copies carry the same defect and
 * the comparison is between two copies of it. Escaping here is what makes the table a table for any
 * string the code holds; `tools/__tests__/test_ontology_table.py` counts the cells, which is the one
 * thing `docDrift` never counted.
 */
function cell(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

export function renderTable(capabilities) {
  const rows = capabilities.map(
    (capability) =>
      `| ${cell(capability.id)} | ${cell(capability.name)} | ${cell(capability.family)} | ${cell(capability.surface)} | ${cell(capability.benchmarks.join(', '))} | ${cell(capability.tier)} | ${cell(capability.acceptance)} | ${cell(capability.status)} |`,
  );
  const header =
    '| id | capability | family | surface | benchmark | tier | acceptance | status |\n|---|---|---|---|---|---|---|---|';
  return [header, ...rows].join('\n');
}

export function docDrift(root, capabilities) {
  const path = join(root, DOC);
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [`${DOC}: missing`];
  }
  const start = text.indexOf(BEGIN);
  const end = text.indexOf(END);
  if (start === -1 || end === -1 || end < start) {
    return [`${DOC}: capability markers missing`];
  }
  const actual = text.slice(start + BEGIN.length, end).trim();
  const expected = renderTable(capabilities).trim();
  if (actual !== expected) {
    // Report the row that moved, not the number of rows. A cell edited in place leaves the count
    // identical, so a line-count message reads "103 lines, code renders 103" -- a drift report that
    // names no drift, which is the message a reader learns to skip.
    const rows = actual.split('\n');
    const expectedRows = expected.split('\n');
    const at = rows.findIndex((row, index) => row !== expectedRows[index]);
    const line = at === -1 ? rows.length : at;
    return [
      `${DOC}: table drifts at line ${line + 1}`,
      `  document: ${rows[line] ?? '<missing>'}`,
      `  code:     ${expectedRows[line] ?? '<missing>'}`,
    ];
  }
  return [];
}

function writeTable(root, capabilities) {
  const path = join(root, DOC);
  const text = readFileSync(path, 'utf8');
  const start = text.indexOf(BEGIN);
  const end = text.indexOf(END);
  const next = `${text.slice(0, start + BEGIN.length)}\n${renderTable(capabilities)}\n${text.slice(end)}`;
  writeFileSync(path, next);
}

async function check(root) {
  const files = walk(root, join(root, ONTOLOGY_DIR));
  const closure = closureProblems(files);
  const reverse = reverseDependencyProblems(root);
  const run = await noStoreRun(root);
  const inventory = await inventoryProblems(root);
  const drift = docDrift(root, inventory.capabilities);
  return {
    root,
    files: files.length,
    closure,
    reverse,
    run: run.problems,
    observations: run.observations,
    inventory: inventory.problems,
    drift,
    census: inventory.census,
    problems: [...closure, ...reverse, ...run.problems, ...inventory.problems, ...drift],
  };
}

// ---------------------------------------------------------------------------------------------
// Self-test: every check is shown failing on a mutated copy.
// ---------------------------------------------------------------------------------------------

function mutate(root, relativePath, transform) {
  const path = join(root, relativePath);
  writeFileSync(path, transform(readFileSync(path, 'utf8')));
}

async function selfTest() {
  const failures = [];
  let mutations = 0;
  const expectFailure = (label, problems) => {
    mutations += 1;
    if (problems.length === 0) failures.push(`${label}: the check did not fail on a mutation`);
  };

  // 1. Closure: an import of a node builtin.
  const files = walk(REPO, join(REPO, ONTOLOGY_DIR));
  const mutated = files.map((file, at) =>
    at === 0 ? { ...file, text: `import { readFileSync } from 'node:fs';\n${file.text}` } : file,
  );
  expectFailure('closure', closureProblems(mutated));
  // ... and a clock read.
  const clocked = [{ relative: 'x.ts', text: 'const t = Date.now();' }];
  expectFailure('closure-clock', closureProblems(clocked));

  // 1b. Closure again: a second local edge out of the layer. `../cache/sha256.js` is the one allowed
  // import, so a sibling cache module is the mutation that proves the allowlist is a list and not a
  // prefix.
  expectFailure('closure-local-edge', [
    ...closureProblems([
      {
        relative: `${ONTOLOGY_DIR.split(sep).join('/')}/compliance.ts`,
        text: "import { defaultEmbeddingCacheKey } from '../cache/embedding-cache.js';",
      },
    ]),
  ]);

  // 2. Reverse dependency: a copy of the tree with one product file importing the layer.
  const copy = mkdtempSync(join(tmpdir(), 'cortex-ontology-'));
  try {
    for (const pkg of ['cortex-core', 'cortex-memory', 'cortex-ai']) {
      const from = join(REPO, 'packages', pkg, 'src');
      const to = join(copy, 'packages', pkg, 'src');
      mkdirSync(to, { recursive: true });
      copyTree(from, to);
    }
    mutate(
      copy,
      join('packages', 'cortex-core', 'src', 'index.ts'),
      (text) => `${text}\nexport * from './ontology/index.js';\n`,
    );
    expectFailure('reverse', reverseDependencyProblems(copy));
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }

  // 3. The no-store detector: an environment read is what a "just this once" database switch looks
  // like, so it is the mutation the closure walk has to catch.
  expectFailure('no-store-detector', [
    ...closureProblems([
      { relative: 'ontology/x.ts', text: 'const flag = process.env.CORTEX_ONTOLOGY_DB;' },
    ]),
  ]);

  // 4. Inventory: a duplicate id is the mutation a hand-edited table produces.
  const layer = await import(
    pathToFileURL(join(REPO, 'packages', 'cortex-core', 'dist', 'ontology', 'index.js')).href
  );
  const duplicated = [...layer.ONTOLOGY_CAPABILITIES, { ...layer.ONTOLOGY_CAPABILITIES[0] }];
  expectFailure(
    'inventory',
    layer.validateCapabilities(duplicated).map((violation) => violation.id),
  );

  // 5. Drift: a document table one row shorter than the code.
  const inventory = await inventoryProblems(REPO);
  expectFailure('drift', docDrift(REPO, inventory.capabilities.slice(0, -1)));

  // 5b. Drift in a cell: the row count is unchanged, and the report has to name the row. Before this
  // message was fixed the mutation passed as a failure with the text "103 lines, code renders 103".
  const edited = inventory.capabilities.map((capability, index) =>
    index === 12 ? { ...capability, acceptance: `${capability.acceptance} (edited)` } : capability,
  );
  mutations += 1;
  const driftReport = docDrift(REPO, edited);
  if (!driftReport.some((line) => line.includes('drifts at line'))) {
    failures.push('drift-cell: the report does not name the row that moved');
  }
  if (!driftReport.some((line) => line.includes('(edited)'))) {
    failures.push('drift-cell: the report does not show what the document says');
  }

  return { failures, mutations };
}

function copyTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from)) {
    const source = join(from, entry);
    const target = join(to, entry);
    if (statSync(source).isDirectory()) copyTree(source, target);
    else writeFileSync(target, readFileSync(source));
  }
}

// ---------------------------------------------------------------------------------------------

/**
 * The CLI runs only when this file is the entry point.
 *
 * `renderTable` is imported by `tools/__tests__/test_ontology_table.py` to check that the committed
 * table has as many cells as its header. Without this guard the import also executed the check and
 * printed `files:`, `observations:` and `census:` to stdout ahead of the table, so the test's own
 * comparison had to strip lines that had nothing to do with what it was comparing -- and a reader
 * of the failure saw the CLI's report where the diff should have been. A module is a set of
 * functions; a side effect that only makes sense for an entry point belongs behind a test for it.
 */
const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

async function main(argv) {
  if (argv.includes('--self-test')) {
    const { failures, mutations } = await selfTest();
    if (failures.length > 0) {
      console.error(`ontology-independence --self-test FAILED\n${failures.join('\n')}`);
      process.exit(1);
    }
    console.log(`ontology-independence --self-test: ${mutations} mutations, all detected`);
    return;
  }

  if (argv.includes('--write')) {
    const inventory = await inventoryProblems(REPO);
    writeTable(REPO, inventory.capabilities);
    console.log(`wrote ${inventory.capabilities.length} capability rows to ${DOC}`);
    return;
  }

  const report = await check(REPO);
  if (argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`files: ${report.files}`);
    console.log(`observations: ${JSON.stringify(report.observations)}`);
    console.log(`census: ${JSON.stringify(report.census)}`);
    for (const problem of report.problems) console.log(`PROBLEM ${problem}`);
  }
  if (report.problems.length > 0) process.exit(1);
}

if (isMain) await main(process.argv.slice(2));
