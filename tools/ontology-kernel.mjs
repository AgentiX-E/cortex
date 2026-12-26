#!/usr/bin/env node
/**
 * The ontology kernel's consumption contract, enforced inside Cortex rather than by a downstream
 * assertion.
 *
 *     node tools/ontology-kernel.mjs             # check, exit 1 on any problem
 *     node tools/ontology-kernel.mjs --json      # the reading, for a test to assert on
 *     node tools/ontology-kernel.mjs --self-test # prove every rule can fail
 *
 * ## What is checked, and which failure each check is aimed at
 *
 * 1. **Package metadata names one entry and every runtime.** `exports["./ontology"]` carries the
 *    types path, the import target, and the `browser`, `worker` and `node` conditions all pointing
 *    at the same built file; the manifest's `entry`, `types` and `runtime.node` agree with
 *    `package.json` (`engines.node`) and the package declares `sideEffects: false`. A consumer
 *    reading the metadata can tell it may load the subpath in a browser or a no-I/O worker without
 *    reading this repository.
 * 2. **The manifest is the guaranteed symbol set.** `ONTOLOGY_KERNEL_MANIFEST.exports` names each
 *    guaranteed symbol with its `kind` and `arity` (`Function.length`); the guaranteed set equals
 *    the 73 symbols consumers load, each exists on the built entry with the stated `typeof` and
 *    `Function.length`. A rename, a dropped export, or a changed parameter count fails by name.
 * 3. **The built closure is portable.** Starting from `dist/ontology/index.js`, every import or
 *    export specifier reachable in the built `.js` modules is relative and stays inside `dist/`; no
 *    `node:` builtin, no bare package specifier, no absolute path. The number of modules and
 *    specifiers is printed so a change to the closure is visible in CI output rather than only in a
 *    bundle size.
 *
 * The digest vector is checked too, because `sha256Hex` is the one guaranteed symbol a consumer
 * previously fetched from a build path (`dist/cache/sha256.js`); its presence on the subpath is the
 * concrete thing that contract buys.
 */

import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const PACKAGE_DIR = 'packages/cortex-core';
const ENTRY = 'dist/ontology/index.js';
const TYPES = 'dist/ontology/index.d.ts';

/** The symbols a consumer loads from the subpath. `sha256Hex` is carried here; `CortexRefusal` is
 * the consumer's own error class, not a Cortex export, so it is not in this list. */
const REQUIRED = [
  'compileOntology',
  'exportOWL',
  'exportSHACL',
  'validateShapes',
  'materializeRl',
  'declareIds',
  'groundMentions',
  'declareCatalog',
  'verifyCatalog',
  'compileModel',
  'matchTerm',
  'enumerateBridges',
  'compileMetric',
  'planAnswer',
  'admitOperation',
  'createProposal',
  'decide',
  'applyPatch',
  'diffDocuments',
  'traverseTyped',
  'declareDocuments',
  'extractCandidates',
  'normaliseSurface',
  'tokenise',
  'canonicalJson',
  'sha256Hex',
  'iri',
  'literal',
  'canonicalQuads',
  'fingerprintQuads',
  'foldNamedGraphs',
  'shapesCacheKey',
  'readShapesGraphCached',
  'partitionByPredicate',
  'materializeRlGuarded',
  'declareBenchmarkDomain',
  'projectReport',
  'liftReport',
  'violationRowKey',
  'checkDsl',
  'composeFunction',
  'executeFunction',
  'trialFunction',
  'createFunctionCatalog',
  'registerFunction',
  'freezeFunctionCatalog',
  'verifyFunctionCatalog',
  'buildGraphSnapshot',
  'graphIndex',
  'gateGraph',
  'gateRows',
  'mergeSnapshots',
  'compileKernel',
  'verifyKernelDigest',
  'mutateKernel',
  'executeKernel',
  'parseSigma',
  'signApproval',
  'applySigmaPatch',
  'roundSample',
  'reconcileDenominator',
  'finalizeResult',
  'holmAdjust',
  'clusterBootstrap',
  'signFlipExact',
  'cohenDz',
  'passAtK',
  'extendAlignmentZone',
  'proposePropertyAlignments',
  'startCertification',
  'applyCertification',
  'attestCertification',
  'certificationPayload',
];

const SHA256_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function blankComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function specifiersOf(text) {
  const found = [];
  const pattern = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)(['"])([^'"]+)\1/g;
  let match = pattern.exec(text);
  while (match !== null) {
    found.push(match[2]);
    match = pattern.exec(text);
  }
  return found;
}

/** Walk the built closure of `entry`, collecting modules and specifiers. */
function closureOf(distDir, entryFile) {
  const seen = new Set();
  const specifiers = [];
  const queue = [entryFile];
  const problems = [];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(file) || !statSync(file).isFile()) {
      problems.push(`missing module in the built closure: ${relative(distDir, file)}`);
      continue;
    }
    const code = blankComments(readFileSync(file, 'utf8'));
    for (const specifier of specifiersOf(code)) {
      specifiers.push(specifier);
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
        problems.push(
          `${relative(distDir, file)}: specifier "${specifier}" is not relative; the kernel may only reach relative modules`,
        );
        continue;
      }
      const target = resolve(dirname(file), specifier);
      const rel = relative(distDir, target);
      if (rel.startsWith('..')) {
        problems.push(`${relative(distDir, file)}: "${specifier}" leaves dist/`);
        continue;
      }
      queue.push(target);
    }
  }
  return { modules: [...seen].map((file) => relative(distDir, file)).sort(), specifiers, problems };
}

let importCounter = 0;

async function checkPackage(pkgDir, options = {}) {
  const required = options.required ?? REQUIRED;
  const problems = [];
  const pkgFile = join(pkgDir, 'package.json');
  const pkg = readJson(pkgFile);
  const distDir = join(pkgDir, 'dist');
  const entryFile = join(pkgDir, ENTRY);
  const typesFile = join(pkgDir, TYPES);

  const subpath = pkg.exports?.['./ontology'];
  if (subpath === undefined || typeof subpath !== 'object') {
    problems.push('package.json exports["./ontology"] is missing');
  } else {
    for (const condition of ['import', 'browser', 'worker', 'node', 'default', 'types']) {
      if (typeof subpath[condition] !== 'string') {
        problems.push(`exports["./ontology"] declares no "${condition}" target`);
      }
    }
    for (const condition of ['import', 'browser', 'worker', 'node', 'default']) {
      const target = subpath[condition];
      if (typeof target === 'string' && target !== './' + ENTRY) {
        problems.push(`exports["./ontology"].${condition} is "${target}", expected "./${ENTRY}"`);
      }
    }
    if (typeof subpath.types === 'string' && subpath.types !== './' + TYPES) {
      problems.push(`exports["./ontology"].types is "${subpath.types}", expected "./${TYPES}"`);
    }
  }
  if (pkg.sideEffects !== false) {
    problems.push('package.json must declare "sideEffects": false for a pure kernel');
  }
  if (!existsSync(entryFile)) problems.push(`missing built entry ${ENTRY}`);
  if (!existsSync(typesFile)) problems.push(`missing built declarations ${TYPES}`);

  const closure = closureOf(distDir, entryFile);
  problems.push(...closure.problems);

  let manifest = null;
  let module = null;
  if (existsSync(entryFile)) {
    const href =
      pathToFileURL(entryFile).href + (options.cacheBust ? `?v=${(importCounter += 1)}` : '');
    try {
      module = await import(href);
    } catch (error) {
      problems.push(`the built entry failed to import: ${error.message}`);
      module = null;
    }
  }
  if (module !== null) {
    manifest = module.ONTOLOGY_KERNEL_MANIFEST;
    if (manifest === null || typeof manifest !== 'object') {
      problems.push('the built entry does not export ONTOLOGY_KERNEL_MANIFEST');
    } else {
      if (manifest.subpath !== `@agentix-e/cortex-core/ontology`) {
        problems.push(`manifest.subpath is ${JSON.stringify(manifest.subpath)}`);
      }
      if (manifest.entry !== './' + ENTRY) {
        problems.push(`manifest.entry is ${JSON.stringify(manifest.entry)}, expected "./${ENTRY}"`);
      }
      if (manifest.types !== './' + TYPES) {
        problems.push(`manifest.types is ${JSON.stringify(manifest.types)}, expected "./${TYPES}"`);
      }
      if (manifest.runtime?.browser !== true || manifest.runtime?.worker !== true) {
        problems.push('manifest.runtime must say browser: true and worker: true');
      }
      if (manifest.runtime?.io !== false) problems.push('manifest.runtime.io must be false');
      if (manifest.runtime?.node !== pkg.engines?.node) {
        problems.push(
          `manifest.runtime.node is ${JSON.stringify(manifest.runtime?.node)}, package engines.node is ${JSON.stringify(pkg.engines?.node)}`,
        );
      }
      const rows = Array.isArray(manifest.exports) ? manifest.exports : [];
      if (rows.length === 0) problems.push('manifest.exports is empty');
      const names = [];
      for (const row of rows) {
        if (typeof row?.name !== 'string' || row.name === '') {
          problems.push(`manifest export row has no name: ${JSON.stringify(row)}`);
          continue;
        }
        names.push(row.name);
        if (row.kind !== 'function') {
          problems.push(`manifest.${row.name}: unsupported kind ${JSON.stringify(row.kind)}`);
        }
        if (!Number.isInteger(row.arity) || row.arity < 0) {
          problems.push(`manifest.${row.name}: arity must be a non-negative integer`);
        }
        const value = module[row.name];
        if (value === undefined) {
          problems.push(`guaranteed export "${row.name}" is missing from the built entry`);
        } else if (typeof value !== 'function') {
          problems.push(`guaranteed export "${row.name}" is ${typeof value}, expected function`);
        } else if (typeof row.arity === 'number' && value.length !== row.arity) {
          problems.push(
            `guaranteed export "${row.name}" has Function.length ${value.length}, manifest says ${row.arity}`,
          );
        }
      }
      const duplicates = names.filter((name, index) => names.indexOf(name) !== index);
      if (duplicates.length > 0) {
        problems.push(`manifest repeats export(s): ${[...new Set(duplicates)].join(', ')}`);
      }
      const missingRequired = required.filter((name) => !names.includes(name));
      if (missingRequired.length > 0) {
        problems.push(
          `manifest does not guarantee required export(s): ${missingRequired.join(', ')}`,
        );
      }
      const extra = names.filter((name) => !required.includes(name));
      if (extra.length > 0) {
        problems.push(`manifest guarantees export(s) not in the required set: ${extra.join(', ')}`);
      }
      if (typeof module.sha256Hex === 'function' && module.sha256Hex('abc') !== SHA256_ABC) {
        problems.push('sha256Hex("abc") does not match the SHA-256 test vector');
      }
    }
  }

  return {
    pkgDir,
    problems,
    modules: closure.modules.length,
    specifiers: closure.specifiers.length,
    manifests: manifest?.exports?.length ?? 0,
  };
}

async function selfTest() {
  const root = mkdtempSync(join(tmpdir(), 'cortex-kernel-guard-'));
  const lines = [];
  let failures = 0;

  function makePackage(name, { pkg = {}, files = {}, swap = null } = {}) {
    const dir = join(root, name);
    mkdirSync(join(dir, 'dist', 'ontology'), { recursive: true });
    const manifest = {
      subpath: '@agentix-e/cortex-core/ontology',
      entry: './dist/ontology/index.js',
      types: './dist/ontology/index.d.ts',
      runtime: { browser: true, worker: true, node: '>=22.0.0', io: false },
      exports: [{ name: 'add', kind: 'function', arity: 2 }],
    };
    const base = {
      name: '@agentix-e/cortex-core',
      version: '0.1.0',
      type: 'module',
      sideEffects: false,
      engines: { node: '>=22.0.0' },
      exports: {
        './ontology': {
          types: './dist/ontology/index.d.ts',
          import: './dist/ontology/index.js',
          browser: './dist/ontology/index.js',
          worker: './dist/ontology/index.js',
          node: './dist/ontology/index.js',
          default: './dist/ontology/index.js',
        },
      },
    };
    const merged = { ...base, ...pkg };
    if (swap?.package) swap.package(merged);
    writeFileSync(join(dir, 'package.json'), JSON.stringify(merged, null, 2));
    writeFileSync(
      join(dir, 'dist', 'ontology', 'index.d.ts'),
      'export declare const ONTOLOGY_KERNEL_MANIFEST: unknown;\n',
    );
    writeFileSync(
      join(dir, 'dist', 'ontology', 'index.js'),
      `export const ONTOLOGY_KERNEL_MANIFEST = ${JSON.stringify(manifest)};\nexport function add(a, b) { return a + b; }\nexport function sha256Hex() { return '${SHA256_ABC}'; }\n`,
    );
    for (const [path, text] of Object.entries(files)) {
      const full = join(dir, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
    return dir;
  }

  const cases = [];
  cases.push({
    name: 'a clean package passes',
    dir: makePackage('good'),
    expect: null,
    required: ['add'],
  });

  const nodePkg = makePackage('node-edge', {
    files: {
      'dist/ontology/index.js':
        "import { readFileSync } from 'node:fs';\nexport const ONTOLOGY_KERNEL_MANIFEST = { subpath: '@agentix-e/cortex-core/ontology', entry: './dist/ontology/index.js', types: './dist/ontology/index.d.ts', runtime: { browser: true, worker: true, node: '>=22.0.0', io: false }, exports: [{ name: 'add', kind: 'function', arity: 2 }] };\nexport function add(a, b) { return a + b; }\n",
    },
  });
  cases.push({
    name: 'a node: builtin in the built closure fails',
    dir: nodePkg,
    expect: /not relative/,
    required: ['add'],
  });

  const barePkg = makePackage('bare-edge', {
    files: {
      'dist/ontology/index.js':
        "import { x } from 'ml-matrix';\nexport const ONTOLOGY_KERNEL_MANIFEST = { subpath: '@agentix-e/cortex-core/ontology', entry: './dist/ontology/index.js', types: './dist/ontology/index.d.ts', runtime: { browser: true, worker: true, node: '>=22.0.0', io: false }, exports: [{ name: 'add', kind: 'function', arity: 2 }] };\nexport function add(a, b) { return a + b; }\n",
    },
  });
  cases.push({
    name: 'a bare package specifier fails',
    dir: barePkg,
    expect: /not relative/,
    required: ['add'],
  });

  const missingPkg = makePackage('missing-symbol');
  writeFileSync(
    join(missingPkg, 'dist', 'ontology', 'index.js'),
    "export const ONTOLOGY_KERNEL_MANIFEST = { subpath: '@agentix-e/cortex-core/ontology', entry: './dist/ontology/index.js', types: './dist/ontology/index.d.ts', runtime: { browser: true, worker: true, node: '>=22.0.0', io: false }, exports: [{ name: 'add', kind: 'function', arity: 2 }] };\n",
  );
  cases.push({
    name: 'a missing guaranteed export fails by name',
    dir: missingPkg,
    expect: /"add" is missing/,
    required: ['add'],
  });

  const arityPkg = makePackage('wrong-arity');
  writeFileSync(
    join(arityPkg, 'dist', 'ontology', 'index.js'),
    "export const ONTOLOGY_KERNEL_MANIFEST = { subpath: '@agentix-e/cortex-core/ontology', entry: './dist/ontology/index.js', types: './dist/ontology/index.d.ts', runtime: { browser: true, worker: true, node: '>=22.0.0', io: false }, exports: [{ name: 'add', kind: 'function', arity: 3 }] };\nexport function add(a, b) { return a + b; }\n",
  );
  cases.push({
    name: 'a wrong arity fails',
    dir: arityPkg,
    expect: /Function.length 2, manifest says 3/,
    required: ['add'],
  });

  const exportsPkg = makePackage('no-condition', {
    swap: {
      package: (merged) => {
        delete merged.exports['./ontology'].browser;
      },
    },
  });
  cases.push({
    name: 'a missing runtime condition fails',
    dir: exportsPkg,
    expect: /no "browser" target/,
    required: ['add'],
  });

  const sidePkg = makePackage('side-effects', { pkg: { sideEffects: true } });
  cases.push({
    name: 'sideEffects: true fails',
    dir: sidePkg,
    expect: /sideEffects/,
    required: ['add'],
  });

  for (const entry of cases) {
    const reading = await checkPackage(entry.dir, { required: entry.required, cacheBust: true });
    const text = reading.problems.join('\n');
    if (entry.expect === null) {
      const ok = reading.problems.length === 0;
      if (!ok) failures += 1;
      lines.push(`${ok ? 'ok  ' : 'FAIL'} ${entry.name}${ok ? '' : `: ${text}`}`);
    } else {
      const ok = entry.expect.test(text);
      if (!ok) failures += 1;
      lines.push(`${ok ? 'ok  ' : 'FAIL'} ${entry.name} -> ${text || '(no problems reported)'}`);
    }
  }
  rmSync(root, { recursive: true, force: true });
  return { lines, failures };
}

const args = process.argv.slice(2);
if (args.includes('--self-test')) {
  const result = await selfTest();
  for (const line of result.lines) console.log(line);
  process.exit(result.failures === 0 ? 0 : 1);
}

const reading = await checkPackage(resolve(REPO, PACKAGE_DIR));
if (args.includes('--json')) {
  console.log(JSON.stringify(reading, null, 2));
} else {
  console.log(
    `ontology kernel: ${reading.manifests} guaranteed export(s), ${reading.modules} built module(s), ${reading.specifiers} relative specifier(s)`,
  );
  for (const problem of reading.problems) console.log(`  PROBLEM ${problem}`);
  if (reading.problems.length === 0) console.log('  OK');
}
process.exit(reading.problems.length === 0 ? 0 : 1);
