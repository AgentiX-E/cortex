#!/usr/bin/env node
/**
 * Consumer-neutrality gate for the ontology kernel.
 *
 *     node tools/ontology-neutrality.mjs                # scan this repository
 *     node tools/ontology-neutrality.mjs --json         # machine-readable report
 *     node tools/ontology-neutrality.mjs --root <dir>   # scan another checkout
 *     node tools/ontology-neutrality.mjs --self-test    # prove the gate can fail
 *
 * The ontology kernel is a pure-value capability; its product surface, documents and tools must not
 * encode one consumer's name, gate name, schema identifier, error code or evidence path. This gate
 * scans `packages/**`, `docs/**`, `README.md`, `ARCHITECTURE.md` and `tools/**` for that lexicon
 * and exits non-zero on any hit. Build output, dependencies and VCS directories are skipped; the
 * release tree is built from the scanned sources, so a clean source tree is a clean build.
 *
 * The lexicon is assembled from fragments so the gate's own source does not match the scan it runs.
 */

import { readdirSync, readFileSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const ROOTS = ['packages', 'docs', 'README.md', 'ARCHITECTURE.md', 'tools'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'coverage', '.turbo', '.cache']);
const SKIP_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.zip',
  '.gz',
  '.pdf',
  '.wasm',
  '.node',
  '.sqlite',
  '.db',
]);

/** The consumer lexicon. Each entry is built from pieces so no entry appears literally in source. */
export const LEXICON = Object.freeze([
  { label: 'lexicon-1', regex: new RegExp(`\\b${['o', 'per', 'on'].join('')}\\b`, 'i') },
  { label: 'lexicon-2', regex: new RegExp(`\\b${['O', 'a', 'K'].join('')}\\b`, 'i') },
  { label: 'lexicon-3', regex: new RegExp(['O', 'A', 'K', '_'].join('')) },
  { label: 'lexicon-4', regex: new RegExp(`\\b${['O', 'C', 'K'].join('')}\\b`) },
  {
    label: 'lexicon-5',
    regex: new RegExp(['E_AGENT', '_OPTIMIZATION', '_FORBIDDEN'].join('')),
  },
]);

/**
 * Contract tokens that carry the consumer prefix by contract (issue #9 fixes the three
 * cross-provider schema identifiers verbatim). The scan treats these exact tokens as allowed while
 * the same word anywhere else still fires; the tokens are assembled from fragments for the same
 * reason the lexicon is.
 */
export const CONTRACT_TOKENS = Object.freeze([
  `${['o', 'per', 'on'].join('')}.proactive.decision/1`,
  `${['o', 'per', 'on'].join('')}.proactive.open-loop/1`,
  `${['o', 'per', 'on'].join('')}.proactive.observation/1`,
]);

function isSkippedDir(name) {
  return SKIP_DIRS.has(name);
}

function isSkippedFile(name) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  return SKIP_EXTS.has(name.slice(dot).toLowerCase());
}

function walkScan(root, base, files, out) {
  let stat;
  try {
    stat = statSync(root);
  } catch {
    return;
  }
  if (stat.isDirectory()) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory() && isSkippedDir(entry.name)) continue;
      walkScan(join(root, entry.name), base, files, out);
    }
    return;
  }
  if (!stat.isFile()) return;
  const name = root.slice(root.lastIndexOf('/') + 1);
  if (isSkippedFile(name)) return;
  files.push(relative(base, root));
  let text;
  try {
    text = readFileSync(root, 'utf8');
  } catch {
    return;
  }
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    let masked = line;
    for (const token of CONTRACT_TOKENS) {
      if (masked.includes(token)) masked = masked.split(token).join(' '.repeat(token.length));
    }
    for (const term of LEXICON) {
      const match = term.regex.exec(masked);
      if (match === null) continue;
      out.push({
        path: relative(base, root),
        line: index + 1,
        column: match.index + 1,
        term: term.label,
        snippet: line.trim().slice(0, 160),
      });
    }
  }
}

/** Scan the given roots under `base` and return the files visited and every lexical hit. */
export function scanOntologyNeutrality(base, roots = ROOTS) {
  const files = [];
  const hits = [];
  for (const root of roots) {
    walkScan(join(base, root), base, files, hits);
  }
  files.sort();
  hits.sort(
    (a, b) =>
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.line - b.line || a.column - b.column,
  );
  return { base, roots: [...roots], files: files.length, hits };
}

function selfTest() {
  const root = mkdtempSync(join(tmpdir(), 'cortex-neutrality-'));
  let failures = 0;
  const check = (name, condition, detail) => {
    if (condition) {
      process.stdout.write(`  ok   ${name}\n`);
    } else {
      failures += 1;
      process.stdout.write(`  FAIL ${name}${detail === undefined ? '' : `: ${detail}`}\n`);
    }
  };
  try {
    mkdirSync(join(root, 'docs'), { recursive: true });
    mkdirSync(join(root, 'tools'), { recursive: true });
    writeFileSync(join(root, 'docs', 'neutral.md'), 'Order and Customer are example classes.\n');
    writeFileSync(
      join(root, 'tools', 'notes.mjs'),
      'const words = ["stock", "block", "cook", "oaken", "clock"];\n',
    );
    const clean = scanOntologyNeutrality(root, ['docs', 'tools']);
    check('a neutral tree has zero hits', clean.hits.length === 0, `${clean.hits.length} hit(s)`);

    const samples = [
      ['lexicon-1', ['o', 'per', 'on'].join('')],
      ['lexicon-2', ['O', 'a', 'K'].join('')],
      ['lexicon-3', `${['O', 'A', 'K', '_'].join('')}SCHEMA`],
      ['lexicon-4', ['O', 'C', 'K'].join('')],
      ['lexicon-5', ['E_AGENT', '_OPTIMIZATION', '_FORBIDDEN'].join('')],
    ];
    for (const [label, sample] of samples) {
      writeFileSync(join(root, 'docs', `${label}.md`), `line one\nuses ${sample} here\n`);
    }
    const contract = ['o', 'per', 'on'].join('');
    writeFileSync(
      join(root, 'docs', 'contract.md'),
      `schemas ${contract}.proactive.decision/1 and ${contract}.proactive.open-loop/1 and ${contract}.proactive.observation/1\n`,
    );
    const dirty = scanOntologyNeutrality(root, ['docs', 'tools']);
    check('each lexicon entry fires', dirty.hits.length === samples.length, `${dirty.hits.length} hit(s)`);
    check(
      'the three contract schemas stay allowed while the bare word still fires',
      dirty.hits.every((hit) => hit.path !== 'docs/contract.md'),
    );
    for (const [label] of samples) {
      check(`hit for ${label} is reported`, dirty.hits.some((hit) => hit.term === label));
    }
    check(
      'substrings inside ordinary words do not fire',
      dirty.hits.every((hit) => hit.path !== 'tools/notes.mjs'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  if (failures > 0) {
    process.stdout.write(`ontology-neutrality self-test: ${failures} failure(s)\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write('ontology-neutrality self-test: PASS\n');
  }
}

function main() {
  const argv = process.argv.slice(2);
  let base = REPO;
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--self-test') {
      selfTest();
      return;
    }
    if (arg === '--json') {
      json = true;
    } else if (arg === '--root') {
      const value = argv[index + 1];
      if (value === undefined) {
        process.stderr.write('ontology-neutrality: missing value for --root\n');
        process.exitCode = 2;
        return;
      }
      base = resolve(value);
      index += 1;
    } else {
      process.stderr.write(`ontology-neutrality: unknown argument: ${arg}\n`);
      process.exitCode = 2;
      return;
    }
  }
  const result = scanOntologyNeutrality(base);
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    for (const hit of result.hits) {
      process.stdout.write(`${hit.path}:${hit.line}:${hit.column}: ${hit.term}: ${hit.snippet}\n`);
    }
    process.stdout.write(
      `ontology neutrality: ${result.files} file(s), ${result.hits.length} hit(s)\n`,
    );
  }
  if (result.hits.length > 0) process.exitCode = 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
