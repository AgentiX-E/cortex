#!/usr/bin/env node
/**
 * The user manual's browser example, executed end to end against the published tarballs.
 *
 * ## What this suite adds to the three beside it
 *
 * `page.html` measures the storage tier, `corpus-page.html` measures the composition over workspace
 * sources, and `tools/install-smoke.mjs` proves the packed tarballs install and render a prompt under
 * Node. None of them answers the question a user following §6.8 of `docs/USER-MANUAL.md` actually
 * asks: **I installed the packages you publish, copied your browser example, built it, and opened it
 * in Chrome — does it work?** The example in the manual was type-checked by `manual-examples.mjs` and
 * never executed; the tarballs were installed and run only under Node.
 *
 * So this probe closes the remaining leg with one run:
 *
 * 1. pack the five published packages into a temporary directory, install them by `file:` in a clean
 *    consumer project (the same install shape a stranger gets), and require the bundle's inputs to sit
 *    inside that project — an input resolved from the workspace would mean the test measured sources
 *    instead of the distribution;
 * 2. read the ```ts fence out of §6.8 of the manual at run time and compile **that text** with esbuild,
 *    substituting only the two `declare const` placeholders the example reserves for the caller's model
 *    and embedder (a recording reader and a deterministic hashed bag of words — no model call);
 * 3. serve the bundle and the consumer's own sqlite-wasm assets and run it in a real Chromium over
 *    OPFS, close the browser, and open a second Chromium on the same profile and origin;
 * 4. require the installed packages' browser prompt bytes to equal the same scenario assembled by the
 *    installed packages under Node, before and after the restart.
 *
 * ## Why the manual is read rather than copied into the harness
 *
 * Because the defect this exists for is the manual drifting from the product. A scenario written out
 * here would keep passing after a rename in the manual; reading the fence means the example that ships
 * is the code that runs. A missing heading, a missing fence, or a missing placeholder is a failed
 * check, not a silent skip.
 *
 * ## Usage
 *
 *   node test/browser/manual-probe.mjs                 # run, write the reading
 *   node test/browser/manual-probe.mjs --self-test     # hermetic checks of fence, injection, comparison
 *   node test/browser/manual-probe.mjs --check \
 *       --committed test/browser/manual-run.json --fresh /tmp/fresh-manual-run.json
 *
 * Environment:
 *   CORTEX_CHROME                 browser binary to launch
 *   CORTEX_RESULTS_MANUAL         where to write the reading (default: manual-run.json beside this file)
 *   CORTEX_MANUAL_PROBE_FAULT     `stale-baseline` shifts the Node digest by one, so the two digest
 *                                 checks must fail and prove the equality is compared rather than echoed
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { findChrome, launch, waitReady } from '../../../cortex-storage/test/browser/cdp.mjs';
import { collector } from '../../../cortex-storage/test/browser/committed.mjs';
import { serveDist } from '../../../cortex-storage/test/browser/server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE = resolve(HERE, '..', '..');
const REPO = resolve(PACKAGE, '..', '..');
const MANUAL = join(REPO, 'docs', 'USER-MANUAL.md');
const RESULTS = process.env.CORTEX_RESULTS_MANUAL ?? join(HERE, 'manual-run.json');

/** The packages this repository publishes, in dependency order. */
const PACKAGES = ['cortex-core', 'cortex-storage', 'cortex-ai', 'cortex-eval', 'cortex-memory'];

/** What the recording reader answers; the baseline under Node returns the same constant. */
const REPLY = 'Berlin';

/** The two turns the manual example remembers, kept here so the baseline can replay them. */
const TURNS = [
  { sessionId: 's1', ordinal: 0, text: 'I moved to Berlin in March.' },
  { sessionId: 's1', ordinal: 1, text: 'My landlord is called Anke.' },
];
const QUESTION = 'Where did I move?';
const NOW = Date.UTC(2026, 0, 1);

/**
 * The §6.8 example, as the manual currently writes it.
 *
 * Returns the fence's text and where it sits. Every failure is an error naming what was looked for:
 * a manual that renumbers its sections must fail loudly rather than skip the suite, because a suite
 * that skipped is indistinguishable from a suite that passed.
 */
export function manualExample(markdown) {
  const lines = markdown.split('\n');
  const headingIndex = lines.findIndex((line) => /^###\s+6\.8\b/.test(line));
  if (headingIndex === -1) throw new Error('the manual has no "### 6.8" heading');
  let fenceIndex = -1;
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    if (/^#{1,3}\s/.test(lines[index])) break;
    if (/^```ts\s*$/.test(lines[index])) {
      fenceIndex = index;
      break;
    }
  }
  if (fenceIndex === -1) throw new Error('section 6.8 of the manual contains no ```ts fence');
  const endIndex = lines.findIndex((line, index) => index > fenceIndex && /^```\s*$/.test(line));
  if (endIndex === -1) throw new Error('the ```ts fence in section 6.8 is not closed');
  const code = lines.slice(fenceIndex + 1, endIndex).join('\n');
  return {
    heading: lines[headingIndex],
    fenceLine: fenceIndex + 1,
    lines: endIndex - fenceIndex - 1,
    code,
  };
}

/** FNV-1a over UTF-16 code units, the same function the page and the baseline compute. */
export function digestOf(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** The port implementations the manual leaves to the caller. One source, pasted into both runtimes. */
function injectedPorts() {
  return {
    llm: `const __seen: string[] = [];
const __logged: unknown[] = [];
const __consoleLog = console.log.bind(console);
console.log = (...args: unknown[]) => {
  __logged.push(...args);
  __consoleLog(...args);
};
const llm: LLM = {
  complete: async (prompt: string) => {
    __seen.push(prompt);
    return ${JSON.stringify(REPLY)};
  },
  completeStructured: async () => {
    throw new Error('unused by this example');
  },
};`,
    embed: `const __EMBED_DIMS = 16;
const embed: EmbedFn = (texts) =>
  Promise.resolve(
    texts.map((text) => {
      const vector = new Array<number>(__EMBED_DIMS).fill(0);
      for (const token of text.toLowerCase().split(/[^a-z0-9]+/)) {
        if (token === '') continue;
        let hash = 0x811c9dc5;
        for (let index = 0; index < token.length; index += 1) {
          hash ^= token.charCodeAt(index);
          hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        vector[hash % __EMBED_DIMS] += (hash & 0x80000000) === 0 ? 1 : -1;
      }
      let norm = 0;
      for (const value of vector) norm += value * value;
      norm = Math.sqrt(norm) || 1;
      return vector.map((value) => Number((value / norm).toFixed(12)));
    }),
  );`,
  };
}

/** Replace the example's two `declare const` placeholders with the injected ports. */
export function injectPorts(code) {
  const ports = injectedPorts();
  const llmLine = 'declare const llm: LLM;';
  const embedLine = 'declare const embed: EmbedFn;';
  if (!code.includes(llmLine))
    throw new Error(`the manual example lost its placeholder: ${llmLine}`);
  if (!code.includes(embedLine))
    throw new Error(`the manual example lost its placeholder: ${embedLine}`);
  const source = code.replace(llmLine, ports.llm).replace(embedLine, ports.embed);
  const harness = `

// The probe's read-out, appended after the manual's own code and using only its bindings.
console.log = __consoleLog;
const __prompt = __seen.length > 0 ? __seen[__seen.length - 1]! : '';
function __digestOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}
(globalThis as Record<string, unknown>).__manual = {
  transcriptTier: transcript.tier,
  transcriptEngine: transcript.engine,
  transcriptRefused: transcript.refused,
  publishedTier: published.tier,
  publishedEngine: published.engine,
  publishedRefused: published.refused,
  corpusSize: await install.corpus.size(),
  sessions: await install.corpus.sessions(),
  promptCount: __seen.length,
  promptChars: __prompt.length,
  promptDigest: __digestOf(__prompt),
  logged: __logged,
};
`;
  return source + harness;
}

/** The Node control arm, as source written into the consumer project. */
function baselineSource() {
  const ports = injectedPorts();
  // The same two-store shape the manual example builds in the browser: transcript and shared.
  const storage = `function memoryStorage() {
  const tables = new Map();
  const key = (table, k) => table + '\u0000' + k;
  const storage = {
    async put(table, k, value) { tables.set(key(table, k), structuredClone(value)); },
    async get(table, k) { const v = tables.get(key(table, k)); return v === undefined ? undefined : structuredClone(v); },
    async del(table, k) { tables.delete(key(table, k)); },
    async query(table) {
      const prefix = table + '\u0000';
      return [...tables.entries()].filter(([k]) => k.startsWith(prefix)).map(([, v]) => structuredClone(v));
    },
    async transaction(fn) { return fn(storage); },
    async close() {},
  };
  return storage;
}`;
  // The injected TypeScript is written for the browser bundle; the baseline is a `.ts` script compiled
  // by esbuild for Node below, so the two sides keep one copy of the ports.
  return `import { assembleMemory } from '@agentix-e/cortex-memory';
import type { EmbedFn, LLM } from '@agentix-e/cortex-core';
${storage}
${ports.llm}
${ports.embed}
const seen = __seen;
const install = assembleMemory({
  llm,
  now: ${NOW},
  storage: memoryStorage(),
  shared: memoryStorage(),
  profile: 'full',
  embed,
});
const report = await install.memory.remember(${JSON.stringify(TURNS)});
const answer = await install.memory.askStored(${JSON.stringify(QUESTION)});
const prompt = seen[seen.length - 1] ?? '';
function digestOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}
const sessions = await install.corpus.sessions();
process.stdout.write(
  JSON.stringify({
    promptChars: prompt.length,
    promptDigest: digestOf(prompt),
    promptCount: seen.length,
    corpusSize: await install.corpus.size(),
    sessionOrder: sessions.map((session) => session.join(' | ')),
    answer,
    reply: ${JSON.stringify(REPLY)},
    logged: __logged,
    appended: report.appended,
  }),
);
`;
}

/** Pack the published packages into `destination`, returning tarball paths by package name. */
function packAll(destination) {
  const tarballs = {};
  for (const name of PACKAGES) {
    const dir = join(REPO, 'packages', name);
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    if (!existsSync(join(dir, 'dist'))) {
      throw new Error(
        `packages/${name}/dist is missing: run pnpm build before the distribution probe`,
      );
    }
    execFileSync('pnpm', ['pack', '--pack-destination', destination], { cwd: dir, stdio: 'pipe' });
    const tarball = join(destination, `agentix-e-${name}-${manifest.version}.tgz`);
    if (!existsSync(tarball)) throw new Error(`pnpm pack produced no tarball for ${name}`);
    tarballs[name] = tarball;
  }
  return tarballs;
}

/** Where the workspace keeps sqlite-wasm's dist; the consumer example loads this package's assets. */
function sqliteWasmDir() {
  const from = createRequire(join(REPO, 'packages', 'cortex-storage', 'package.json'));
  return dirname(from.resolve('@sqlite.org/sqlite-wasm/package.json')) + '/dist';
}

/** Write and install a clean consumer project depending on the tarballs by `file:`. */
function installConsumer(project, tarballs, sqliteDist) {
  const dependencies = {};
  const overrides = {};
  for (const [name, tarball] of Object.entries(tarballs)) {
    dependencies[`@agentix-e/${name}`] = `file:${tarball}`;
    overrides[`@agentix-e/${name}`] = `file:${tarball}`;
  }
  // sqlite-wasm is the platform asset the manual's `sqliteModuleUrl` names; a consumer adds it beside
  // the Cortex packages, so installing it here mirrors that arrangement without downloading anything.
  dependencies['@sqlite.org/sqlite-wasm'] = `file:${dirname(sqliteDist)}`;
  writeFileSync(
    join(project, 'package.json'),
    `${JSON.stringify(
      {
        name: 'cortex-manual-smoke',
        private: true,
        type: 'module',
        dependencies,
        pnpm: { overrides },
      },
      null,
      2,
    )}\n`,
  );
  const result = spawnSync('pnpm', ['install', '--ignore-scripts', '--reporter=silent'], {
    cwd: project,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    const detail = `${result.stdout ?? ''}${result.stderr ?? ''}`
      .trim()
      .split('\n')
      .slice(-6)
      .join(' | ');
    throw new Error(`pnpm install failed in the consumer project: ${detail}`);
  }
}

/** The page that imports the built example and reports the read-out or the failure text. */
function pageHtml() {
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>cortex manual example</title></head>
  <body>
    <pre id="log"></pre>
    <script type="module">
      try {
        await import('/bundle/main.js');
        window.__pageResult = { ok: true, manual: globalThis.__manual };
      } catch (error) {
        const text = String((error && error.stack) || error);
        document.getElementById('log').textContent = text;
        window.__pageResult = { ok: false, error: text };
      }
      window.__ready = true;
    </script>
  </body>
</html>
`;
}

/** Bundle the manual example and its worker entry against the installed consumer project. */
async function buildConsumer(project, outdir, example) {
  writeFileSync(join(project, 'manual-example.ts'), injectPorts(example.code));
  writeFileSync(
    join(project, 'storage-worker.ts'),
    "import '@agentix-e/cortex-storage/opfs/worker';\n",
  );
  const shared = {
    absWorkingDir: project,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: false,
    sourcemap: false,
    splitting: false,
    metafile: true,
    logLevel: 'silent',
  };
  const main = await build({
    ...shared,
    entryPoints: [join(project, 'manual-example.ts')],
    outfile: join(outdir, 'main.js'),
  });
  const worker = await build({
    ...shared,
    entryPoints: [join(project, 'storage-worker.ts')],
    outfile: join(outdir, 'storage-worker.js'),
  });
  const normalize = (input) =>
    input.startsWith(`${project}/`) ? input.slice(project.length + 1) : input;
  const inputs = Object.keys(main.metafile.inputs).map(normalize);
  const workerInputs = Object.keys(worker.metafile.inputs).map(normalize);
  // Every dependency input must come from the consumer's own node_modules (the tarball installs). A
  // path from the workspace would mean the bundler resolved the source tree and the probe proved
  // nothing about what a consumer installs. The two entry files the probe writes are the only inputs
  // allowed outside node_modules.
  const entryFiles = new Set(['manual-example.ts', 'storage-worker.ts']);
  const fromInstalled = (input) => input.startsWith('node_modules/.pnpm/@agentix-e+cortex-');
  const outside = [...inputs, ...workerInputs].filter(
    (input) => !entryFiles.has(input) && !input.startsWith('node_modules/'),
  );
  return {
    mainInputs: inputs.length,
    workerInputs: workerInputs.length,
    mainBytes: Object.values(main.metafile.outputs)[0].bytes,
    workerBytes: Object.values(worker.metafile.outputs)[0].bytes,
    installedOnly: outside.length === 0 && inputs.some(fromInstalled),
  };
}

/** Compile and run the Node baseline script inside the installed consumer project. */
async function runBaseline(project) {
  writeFileSync(join(project, 'baseline.ts'), baselineSource());
  await build({
    absWorkingDir: project,
    entryPoints: [join(project, 'baseline.ts')],
    outfile: join(project, 'baseline.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    packages: 'external',
    logLevel: 'silent',
  });
  const result = spawnSync('node', ['baseline.mjs'], { cwd: project, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`the Node baseline failed: ${(result.stderr ?? '').trim().slice(0, 400)}`);
  }
  return JSON.parse(result.stdout);
}

/**
 * Differences between a committed reading and a fresh one.
 *
 * The check list compares names, order and verdicts the way `committed.mjs` does for the other
 * browser suites. The facts go further because this reading pins a **prompt digest**: a template
 * change can leave every check green while changing the bytes a customer's model is sent, and the
 * committed digest is the only place that regression would show up.
 */
export function readingDifferences(committed, fresh) {
  const differences = [];
  const before = committed.checks ?? [];
  const after = fresh.checks ?? [];
  if (before.length !== after.length)
    differences.push(`${before.length} checks against ${after.length}`);
  for (let index = 0; index < Math.min(before.length, after.length); index += 1) {
    if (before[index].name !== after[index].name) {
      differences.push(
        `#${index + 1} is named "${before[index].name}", fresh "${after[index].name}"`,
      );
    }
    if (before[index].ok !== after[index].ok) {
      differences.push(
        `#${index + 1} "${before[index].name}" was ${before[index].ok}, fresh ${after[index].ok}`,
      );
    }
  }
  for (const key of ['promptChars', 'promptDigest', 'promptCount', 'corpusSize']) {
    if (committed.baseline?.[key] !== fresh.baseline?.[key]) {
      differences.push(
        `baseline.${key} was ${committed.baseline?.[key]}, fresh ${fresh.baseline?.[key]}`,
      );
    }
  }
  if (
    JSON.stringify(committed.baseline?.sessionOrder) !==
    JSON.stringify(fresh.baseline?.sessionOrder)
  ) {
    differences.push('baseline.sessionOrder changed');
  }
  for (const key of ['digestMatches', 'survivesRestart']) {
    if (committed.summary?.[key] !== true) differences.push(`committed summary.${key} is not true`);
    if (fresh.summary?.[key] !== true) differences.push(`fresh summary.${key} is not true`);
  }
  return differences;
}

function selfTest() {
  let assertions = 0;
  const assert = (ok, message) => {
    assertions += 1;
    if (!ok) throw new Error(`self-test: ${message}`);
  };
  const manual = readFileSync(MANUAL, 'utf8');
  const example = manualExample(manual);
  assert(example.code.includes('assembleMemory'), 'the extracted example does not assemble memory');
  assert(example.code.includes('openOpfsStorage'), 'the extracted example does not open OPFS');
  const injected = injectPorts(example.code);
  assert(!injected.includes('declare const llm'), 'the llm placeholder survived injection');
  assert(!injected.includes('declare const embed'), 'the embed placeholder survived injection');
  assert(
    injected.includes('I moved to Berlin in March.'),
    'the example body changed during injection',
  );
  for (const [label, text, pattern] of [
    ['a manual without §6.8', '# title\n', /no "### 6\.8"/],
    ['a section without a ts fence', '### 6.8 Example\n\n\`\`\`js\nx\n\`\`\`\n', /no ```ts fence/],
    ['an unclosed fence', '### 6.8 Example\n\n\`\`\`ts\nconst x = 1;\n', /not closed/],
  ]) {
    let threw = false;
    try {
      manualExample(text);
    } catch (error) {
      threw = pattern.test(error.message);
    }
    assert(threw, `${label} was accepted`);
  }
  let missingPlaceholder = false;
  try {
    injectPorts('const x = 1;');
  } catch (error) {
    missingPlaceholder = /lost its placeholder/.test(error.message);
  }
  assert(missingPlaceholder, 'an example without placeholders was accepted');

  const clean = {
    baseline: {
      promptChars: 10,
      promptDigest: 42,
      promptCount: 1,
      corpusSize: 2,
      sessionOrder: ['a | b'],
    },
    checks: [
      { name: 'one', ok: true, detail: '' },
      { name: 'two', ok: true, detail: '' },
    ],
    summary: { digestMatches: true, survivesRestart: true },
  };
  assert(
    readingDifferences(clean, structuredClone(clean)).length === 0,
    'a conforming reading differs from itself',
  );
  const mutations = [
    [
      () => ({ ...clean, checks: [{ ...clean.checks[0], ok: false }, clean.checks[1]] }),
      /was true, fresh false/,
    ],
    [() => ({ ...clean, checks: [clean.checks[1], clean.checks[0]] }), /is named "one"/],
    [() => ({ ...clean, checks: [clean.checks[0]] }), /2 checks against 1/],
    [
      () => ({ ...clean, baseline: { ...clean.baseline, promptDigest: 43 } }),
      /baseline\.promptDigest/,
    ],
    [
      () => ({ ...clean, summary: { ...clean.summary, digestMatches: false } }),
      /summary\.digestMatches/,
    ],
  ];
  for (const [make, pattern] of mutations) {
    const differences = readingDifferences(clean, make());
    assert(
      differences.length > 0 && pattern.test(differences.join('\n')),
      `mutation not reported: ${pattern}`,
    );
  }
  console.log(`ok self-test: ${assertions} assertions`);
}

async function checkCommitted() {
  const argv = process.argv;
  const committedFlag = argv.indexOf('--committed');
  const freshFlag = argv.indexOf('--fresh');
  const committedPath =
    committedFlag >= 0 ? resolve(argv[committedFlag + 1]) : join(HERE, 'manual-run.json');
  const freshPath = freshFlag >= 0 ? resolve(argv[freshFlag + 1]) : RESULTS;
  if (!existsSync(committedPath)) {
    console.error(`FAIL no committed reading at ${committedPath}`);
    process.exitCode = 1;
    return;
  }
  if (!existsSync(freshPath)) {
    console.error(`FAIL no fresh reading at ${freshPath}`);
    process.exitCode = 1;
    return;
  }
  const committed = JSON.parse(readFileSync(committedPath, 'utf8'));
  const fresh = JSON.parse(readFileSync(freshPath, 'utf8'));
  const differences = readingDifferences(committed, fresh);
  if (differences.length > 0) {
    console.error(`FAIL ${freshPath} disagrees with ${committedPath}:`);
    for (const difference of differences) console.error(`  ${difference}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `ok ${freshPath} agrees with ${committedPath}: ${fresh.checks.length} checks identical in order and` +
      ` verdict, prompt ${fresh.baseline.promptChars} chars, digest ${fresh.baseline.promptDigest}`,
  );
}

async function main() {
  if (process.argv.includes('--self-test')) {
    selfTest();
    return;
  }
  if (process.argv.includes('--check')) {
    await checkCommitted();
    return;
  }

  const chrome = findChrome();
  if (chrome === undefined) {
    console.error('no Chromium found: set CORTEX_CHROME to one, or install playwright browsers');
    process.exitCode = 2;
    return;
  }

  const example = manualExample(readFileSync(MANUAL, 'utf8'));
  const root = mkdtempSync(join(tmpdir(), 'cortex-manual-smoke-'));
  const tarballsDir = join(root, 'tarballs');
  const project = join(root, 'project');
  const outdir = join(root, 'bundle');
  const profile = mkdtempSync(join(tmpdir(), 'cortex-manual-profile-'));
  mkdirSync(tarballsDir);
  mkdirSync(project);
  mkdirSync(outdir);

  const probe = collector();
  const check = probe.check;
  /** Every check in reading order, including the build check that runs before any page exists. */
  const allChecks = [];
  const record = (name, ok, detail) => {
    const entry = { name, ok: ok === true, detail };
    allChecks.push(entry);
    check(name, ok, detail);
    return entry;
  };
  let server;
  const phases = {};
  let baseline;
  let built;
  try {
    const tarballs = packAll(tarballsDir);
    const sqliteDist = sqliteWasmDir();
    installConsumer(project, tarballs, sqliteDist);
    built = await buildConsumer(project, outdir, example);
    record(
      'the installed tarballs build the manual example for a browser',
      built.mainBytes > 0 &&
        built.workerBytes > 0 &&
        built.mainInputs > 1 &&
        built.workerInputs > 0 &&
        built.installedOnly,
      `${built.mainInputs} inputs / ${built.mainBytes} B main, ${built.workerInputs} input(s) / ` +
        `${built.workerBytes} B worker, installedOnly=${built.installedOnly}`,
    );

    baseline = await runBaseline(project);
    if (process.env.CORTEX_MANUAL_PROBE_FAULT === 'stale-baseline') baseline.promptDigest += 1;

    // The worker URL in the manual is `new URL('./storage-worker.js', import.meta.url)` relative to
    // `/bundle/main.js`, and the sqlite URL is `sqlite-wasm/dist/index.mjs` relative to it too. Copying
    // the consumer's sqlite-wasm dist under `/bundle/sqlite-wasm/dist/` makes both URLs resolve exactly
    // as the example spells them, without rewriting the manual.
    const consumerSqlite = join(project, 'node_modules', '@sqlite.org', 'sqlite-wasm', 'dist');
    for (const asset of [
      'index.mjs',
      'index.d.mts',
      'node.mjs',
      'sqlite3-opfs-async-proxy.js',
      'sqlite3.wasm',
      'sqlite3-worker1.mjs',
    ]) {
      const target = join(outdir, 'sqlite-wasm', 'dist', asset);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(consumerSqlite, asset), target);
    }
    writeFileSync(join(outdir, 'page.html'), pageHtml());

    const started = await serveDist(0, [{ prefix: '/bundle/', dir: outdir }], {
      vendorDir: consumerSqlite,
    });
    server = started.server;
    const { origin } = started;

    /** Launch Chromium on the shared profile, open the page, and read the example's result. */
    const launchPage = async () => {
      const launched = await launch({
        chrome,
        profile,
        port: 9400 + Math.floor(Math.random() * 400),
      });
      try {
        await launched.connection.send('Page.navigate', {
          url: `${origin}/bundle/page.html`,
        });
        await waitReady(launched.connection);
        return await launched.connection.evaluate('window.__pageResult');
      } finally {
        await launched.close();
      }
    };

    /** What both launches report, so the restart comparison compares one shape. */
    const factsOf = (page) => ({
      ok: page.ok === true,
      error: page.ok === true ? undefined : page.error,
      transcriptTier: page.manual?.transcriptTier,
      transcriptEngine: page.manual?.transcriptEngine,
      transcriptRefused: page.manual?.transcriptRefused,
      publishedTier: page.manual?.publishedTier,
      publishedEngine: page.manual?.publishedEngine,
      publishedRefused: page.manual?.publishedRefused,
      corpusSize: page.manual?.corpusSize,
      sessions: page.manual?.sessions,
      promptCount: page.manual?.promptCount,
      promptChars: page.manual?.promptChars,
      promptDigest: page.manual?.promptDigest,
      logged: page.manual?.logged,
    });

    const writePage = await launchPage();
    const write = factsOf(writePage);
    phases.write = { facts: write, checks: [] };

    const writeChecks = [];
    const writeCheck = (name, ok, detail) => {
      writeChecks.push(record(name, ok, detail));
    };
    writeCheck(
      'the manual example runs and opens OPFS for both stores',
      write.ok &&
        write.transcriptTier === 'opfs' &&
        write.publishedTier === 'opfs' &&
        (write.transcriptRefused ?? []).length === 0 &&
        (write.publishedRefused ?? []).length === 0,
      `${write.transcriptEngine} / ${write.publishedEngine}${write.error ? ` / ${write.error}` : ''}`,
    );
    writeCheck(
      'the manual example remembers the transcript and answers the question',
      write.corpusSize === TURNS.length &&
        JSON.stringify(write.sessions) === JSON.stringify([TURNS.map((turn) => turn.text)]) &&
        write.logged?.[write.logged.length - 1] === REPLY,
      `corpus ${write.corpusSize} turn(s), logged ${JSON.stringify(write.logged)}`,
    );
    writeCheck(
      'the prompt the browser renders equals the installed packages on node',
      write.promptCount === baseline.promptCount &&
        write.promptChars === baseline.promptChars &&
        write.promptDigest === baseline.promptDigest,
      `chars ${write.promptChars} vs ${baseline.promptChars}, digest ${write.promptDigest} vs ${baseline.promptDigest}`,
    );
    phases.write.checks = writeChecks;

    const readPage = await launchPage();
    const read = factsOf(readPage);
    phases.read = { facts: read, checks: [] };
    const readChecks = [];
    const readCheck = (name, ok, detail) => {
      readChecks.push(record(name, ok, detail));
    };
    readCheck(
      'the transcript survives the browser closing',
      read.ok &&
        read.transcriptTier === 'opfs' &&
        read.corpusSize === TURNS.length &&
        JSON.stringify(read.sessions) === JSON.stringify([TURNS.map((turn) => turn.text)]),
      `corpus ${read.corpusSize} turn(s), sessions ${JSON.stringify(read.sessions)}${read.error ? ` / ${read.error}` : ''}`,
    );
    readCheck(
      'the same question after a restart produces the same prompt',
      read.ok &&
        read.promptChars === baseline.promptChars &&
        read.promptDigest === baseline.promptDigest &&
        read.promptDigest === write.promptDigest,
      `chars ${read.promptChars}, digest ${read.promptDigest} vs ${baseline.promptDigest} (node) and ${write.promptDigest} (before restart)`,
    );
    phases.read.checks = readChecks;

    const checks = allChecks;
    const failures = checks.filter((entry) => !entry.ok);
    const report = {
      chrome,
      origin,
      engine: 'chromium',
      manual: {
        path: 'docs/USER-MANUAL.md',
        heading: example.heading,
        fenceLine: example.fenceLine,
        lines: example.lines,
        sha256: createHash('sha256').update(example.code).digest('hex'),
      },
      built,
      baseline: {
        promptChars: baseline.promptChars,
        promptDigest: baseline.promptDigest,
        promptCount: baseline.promptCount,
        corpusSize: baseline.corpusSize,
        sessionOrder: baseline.sessionOrder,
        answer: baseline.answer,
        reply: baseline.reply,
      },
      phases,
      checks,
      failures,
      summary: {
        checks: checks.length,
        passed: checks.length - failures.length,
        failed: failures.length,
        digestMatches:
          write.promptDigest === baseline.promptDigest &&
          read.promptDigest === baseline.promptDigest,
        survivesRestart: read.corpusSize === write.corpusSize && read.corpusSize === TURNS.length,
      },
      note:
        'The manual example from §6.8 is read from docs/USER-MANUAL.md, compiled against packages ' +
        'installed from tarballs, and run in a real Chromium over OPFS twice on one profile and one ' +
        'origin. The prompt digest is compared with the same scenario assembled by the installed ' +
        'packages under Node. No model and no embedding service is called.',
    };

    mkdirSync(dirname(RESULTS), { recursive: true });
    writeFileSync(RESULTS, `${JSON.stringify(report, null, 2)}\n`);
    console.log(
      `\n${report.summary.passed}/${report.summary.checks} checks passed -> ${RESULTS}\n` +
        `manual §6.8 line ${example.fenceLine}, prompt ${baseline.promptChars} chars, digest ` +
        `${baseline.promptDigest}: node ${baseline.promptDigest}, browser ${write.promptDigest}, ` +
        `after restart ${read.promptDigest}`,
    );
    if (failures.length > 0) process.exitCode = 1;
  } finally {
    if (server !== undefined) server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (error) {
      console.error(
        `note: could not remove the temporary profile ${profile}: ${error.code ?? error}`,
      );
    }
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
