#!/usr/bin/env node
/**
 * The release candidate: what `0.1.0` is made of, and whether this tree still is that.
 *
 * ## Why the publishability signal was not enough
 *
 * `tools/release-signal.mjs` answers "may this repository be published": every gate passes, the
 * product face carries values, every aim miss names an action. A yes is a statement about the
 * *matrix*. It says nothing about the *artifact*: which tarballs, of which bytes, at which version.
 * Two trees can both be publishable and produce different bytes, and a "publishable: YES" sentence
 * copied into a report cannot be checked against anything afterwards.
 *
 * This file turns the yes into a manifest that can be. It packs each published package exactly as
 * `npm publish` would (`pnpm pack`, which rewrites `workspace:*` to the concrete version), reads the
 * tarball back and records a canonical content digest of it -- per-file SHA-256 over the sorted
 * entries, with the packed `package.json` key-sorted -- plus its file count and unpacked size, the
 * package versions and the release signal it was frozen with. `--check` re-derives the same manifest
 * from the current tree and refuses to pass if a single file of any tarball moved.
 *
 * ## Why the digest is over the unpacked entries and not the `.tgz` bytes
 *
 * The tarball bytes are not a function of the tree: `pnpm pack` rewrites `package.json` (so
 * `workspace:*` becomes the concrete version) and, for a package with several workspace
 * dependencies, the order of the rewritten dependency keys varies between runs. Measured in round
 * 214 on `cortex-memory`: two consecutive packs of the unchanged tree produced 1,257,593 and
 * 1,257,592 bytes with the same 207 files, differing only in whether `@agentix-e/cortex-storage`
 * was written before or after `@agentix-e/cortex-eval`; the tarball SHA-256 differed, the content
 * did not. A digest over the unpacked entries with the `package.json` canonicalised is the same for
 * both, and still changes the moment any code file, export, version or dependency does.
 *
 * ## What is frozen, and what is deliberately not
 *
 * * **Frozen**: the eight package names, the eight versions, and for each tarball its canonical
 *   content digest, its file count and its unpacked byte size, plus the release signal verdict.
 * * **Not frozen**: the commit id (the repository rewrites its own commit when it pushes through the
 *   Git Data API), the date (`generated`) and the Node version (`node`) -- a manifest that named
 *   the commit could never match its own repository. `--check` ignores those three fields and
 *   compares everything else.
 *
 * ## The two commands that matter
 *
 *     node tools/release-candidate.mjs --emit ../cortex-docs/evidence/release-candidate-0.1.0.json
 *     node tools/release-candidate.mjs --check ../cortex-docs/evidence/release-candidate-0.1.0.json
 *     node tools/release-candidate.mjs --self-test
 *
 * `--check` exits 0 only when the candidate is publishable and every package matches the frozen
 * manifest; otherwise it prints one line per drifted package or clause. `--json` prints the
 * manifest the tree would emit now. The cost is deterministic `pnpm pack` runs and no model calls.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

/** The schema this manifest is written in. A reader that does not know it should not compare. */
export const SCHEMA = 'cortex-release-candidate/1';

/** The published packages, in dependency order (the order `install-smoke` installs them). */
export const PACKAGES = Object.freeze([
  'cortex-core',
  'cortex-otel',
  'cortex-storage',
  'cortex-ai',
  'cortex-eval',
  'cortex-memory',
  'cortex-io',
  'cortex-playground',
]);

/** The one version the candidate is cut at; every package must carry it. */
export function candidateOf(manifests) {
  const versions = new Set(manifests.map((manifest) => manifest.version));
  if (versions.size !== 1) {
    throw new Error(
      `release candidate needs one version across packages, found: ${[...versions].sort().join(', ')}`,
    );
  }
  return [...versions][0];
}

/**
 * The JSON a value has when its object keys are sorted, recursively.
 *
 * `pnpm pack` writes the rewritten `package.json` with its workspace dependencies in an order that
 * differs between runs; sorting the keys removes that order from the digest without removing the
 * value. Arrays keep their order -- a dependency list does not, but an `exports` condition list
 * does, and sorting it would change its meaning.
 */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function walk(dir, prefix, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) walk(full, path, out);
    else out.push({ path, full });
  }
}

/**
 * Pack one package into `destination` and read the tarball's facts back from its contents.
 *
 * The tarball is extracted and every file is read: the digest is a SHA-256 over the sorted
 * `path\0sha256` lines, where the packed `package.json` is canonicalised (key-sorted JSON) first.
 * The file count and unpacked byte size are recorded beside it.
 */
export function packFacts(packageDir, destination, name) {
  execFileSync('pnpm', ['pack', '--pack-destination', destination], {
    cwd: packageDir,
    stdio: 'pipe',
    encoding: 'utf8',
  });
  // `pnpm pack` names the file after the manifest, which is not the directory name for every
  // package; find the single `.tgz` in the destination instead of predicting the name.
  const entries = readdirSync(destination).filter((entry) => entry.endsWith('.tgz'));
  if (entries.length !== 1) {
    throw new Error(`pnpm pack produced ${String(entries.length)} tarballs for ${name}`);
  }
  const extractDir = `${destination}${sep}unpacked`;
  mkdirSync(extractDir, { recursive: true });
  execFileSync('tar', ['-xzf', join(destination, entries[0]), '-C', extractDir], {
    encoding: 'utf8',
  });
  const files = [];
  walk(join(extractDir, 'package'), '', files);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const lines = [];
  let unpackedBytes = 0;
  for (const file of files) {
    const raw = readFileSync(file.full);
    unpackedBytes += statSync(file.full).size;
    const content =
      file.path === 'package.json'
        ? Buffer.from(canonicalJson(JSON.parse(raw.toString('utf8'))), 'utf8')
        : raw;
    lines.push(`${file.path}\0${createHash('sha256').update(content).digest('hex')}`);
  }
  const digest = createHash('sha256').update(lines.join('\n')).digest('hex');
  return { digest, files: files.length, unpackedBytes };
}

/** Read every package manifest and pack every package into one temporary destination. */
export function collectArtifacts(repo = REPO) {
  const workDir = mkdtempSync(join(tmpdir(), 'cortex-release-candidate-'));
  try {
    const artifacts = [];
    const manifests = [];
    for (const name of PACKAGES) {
      const packageDir = join(repo, 'packages', name);
      const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
      manifests.push({ name: manifest.name, version: manifest.version });
      const destination = join(workDir, name);
      mkdirSync(destination, { recursive: true });
      const facts = packFacts(packageDir, destination, name);
      artifacts.push({
        name: manifest.name,
        version: manifest.version,
        files: facts.files,
        unpackedBytes: facts.unpackedBytes,
        digest: facts.digest,
      });
    }
    return { artifacts, version: candidateOf(manifests) };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

/** The release signal this tree produces right now, parsed from the signal tool's own JSON. */
export function readSignal(repo = REPO) {
  const run = spawnSync(process.execPath, [join(repo, 'tools', 'release-signal.mjs'), '--json'], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  let signal;
  try {
    signal = JSON.parse(run.stdout ?? '');
  } catch {
    throw new Error(
      `release-signal did not print JSON (exit ${String(run.status)}): ${String(run.stderr ?? '')
        .trim()
        .slice(-400)}`,
    );
  }
  return signal;
}

/** Assemble the manifest for one tree: artifacts, versions, the signal, and its own date. */
export function buildCandidate(repo = REPO, date = new Date().toISOString().slice(0, 10)) {
  const root = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const { artifacts, version } = collectArtifacts(repo);
  const signal = readSignal(repo);
  return {
    schema: SCHEMA,
    candidate: version,
    generated: date,
    node: process.version,
    packageManager: root.packageManager ?? null,
    signal: {
      publishable: signal.publishable,
      clauses: signal.clauses,
      blockers: signal.blockers,
    },
    artifacts,
  };
}

/**
 * Compare a frozen manifest with the one this tree produces now.
 *
 * Returns one sentence per difference; an empty array means the tree is the candidate. The fields
 * that describe the moment rather than the artifact (`generated`, `node`, `packageManager`) are
 * not compared. The committed signal must say publishable, and the current signal must too: a
 * candidate frozen while green that is checked while red is a drift even if no tarball moved,
 * because the manifest claims the candidate is publishable.
 */
export function compareCandidate(committed, current) {
  const drift = [];
  if (committed.schema !== SCHEMA)
    drift.push(`schema: frozen ${String(committed.schema)} vs ${SCHEMA}`);
  if (committed.candidate !== current.candidate) {
    drift.push(`candidate: frozen ${String(committed.candidate)} vs ${current.candidate}`);
  }
  if (committed.signal?.publishable !== true) {
    drift.push('the frozen manifest was not publishable');
  }
  if (current.signal?.publishable !== true) {
    const blockers = (current.signal?.blockers ?? []).join('; ') || 'no blocker named';
    drift.push(`the current tree is not publishable: ${blockers}`);
  }
  const frozen = new Map((committed.artifacts ?? []).map((artifact) => [artifact.name, artifact]));
  const now = new Map((current.artifacts ?? []).map((artifact) => [artifact.name, artifact]));
  for (const name of [...new Set([...frozen.keys(), ...now.keys()])].sort()) {
    const was = frozen.get(name);
    const is = now.get(name);
    if (was === undefined) {
      drift.push(`${name}: absent from the frozen manifest`);
      continue;
    }
    if (is === undefined) {
      drift.push(`${name}: absent from this tree`);
      continue;
    }
    if (was.version !== is.version) drift.push(`${name}: version ${was.version} → ${is.version}`);
    if (was.files !== is.files) drift.push(`${name}: files ${was.files} → ${is.files}`);
    if (was.unpackedBytes !== is.unpackedBytes) {
      drift.push(`${name}: unpacked bytes ${was.unpackedBytes} → ${is.unpackedBytes}`);
    }
    if (was.digest !== is.digest) {
      drift.push(
        `${name}: digest ${String(was.digest).slice(0, 12)}… → ${String(is.digest).slice(0, 12)}…`,
      );
    }
  }
  return drift;
}

/** A one-screen summary of the manifest, used when no other mode is asked for. */
export function renderCandidate(candidate) {
  const lines = [
    `release candidate ${candidate.candidate} — ${candidate.signal.publishable ? 'publishable' : 'NOT publishable'}`,
    `  ${candidate.signal.clauses.gatesPass.gates} gate(s), ${candidate.artifacts.length} package(s), generated ${candidate.generated} on node ${candidate.node}`,
  ];
  for (const artifact of candidate.artifacts) {
    lines.push(
      `  ${artifact.name} ${artifact.version}  ${String(artifact.files)} files  ` +
        `${String(artifact.unpackedBytes)} bytes unpacked  digest ${artifact.digest}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** Built-in assertions over the pure comparison; no pack, no signal. */
function selfTest() {
  const base = {
    schema: SCHEMA,
    candidate: '0.1.0',
    generated: '2026-12-29',
    node: 'v22.13.0',
    packageManager: 'pnpm@9.15.0',
    signal: { publishable: true, clauses: {}, blockers: [] },
    artifacts: [
      {
        name: '@agentix-e/cortex-core',
        version: '0.1.0',
        files: 10,
        unpackedBytes: 100,
        digest: 'a'.repeat(64),
      },
      {
        name: '@agentix-e/cortex-ai',
        version: '0.1.0',
        files: 5,
        unpackedBytes: 50,
        digest: 'b'.repeat(64),
      },
    ],
  };
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const cases = [];
  cases.push(['identical manifests pass', compareCandidate(base, clone(base)).length === 0]);
  const dateOnly = clone(base);
  dateOnly.generated = '2030-01-01';
  dateOnly.node = 'v99.0.0';
  cases.push(['the date and node do not drift', compareCandidate(base, dateOnly).length === 0]);
  const digest = clone(base);
  digest.artifacts[0].digest = 'c'.repeat(64);
  const digestDrift = compareCandidate(base, digest);
  cases.push([
    'one changed digest is named',
    digestDrift.length === 1 &&
      digestDrift[0].includes('@agentix-e/cortex-core') &&
      digestDrift[0].includes('digest'),
  ]);
  const size = clone(base);
  size.artifacts[1].unpackedBytes = 51;
  cases.push([
    'one changed size is named',
    compareCandidate(base, size).some((line) => line.includes('unpacked bytes 50 → 51')),
  ]);
  const version = clone(base);
  version.artifacts[1].version = '0.1.1';
  cases.push([
    'one changed version is named',
    compareCandidate(base, version).some((line) => line.includes('version 0.1.0 → 0.1.1')),
  ]);
  const missing = clone(base);
  missing.artifacts = missing.artifacts.slice(0, 1);
  cases.push([
    'a package missing from the tree is named',
    compareCandidate(base, missing).some((line) => line.includes('absent from this tree')),
  ]);
  const extra = clone(base);
  extra.artifacts.push({
    name: '@agentix-e/cortex-io',
    version: '0.1.0',
    files: 1,
    unpackedBytes: 1,
    digest: 'd'.repeat(64),
  });
  cases.push([
    'a package missing from the manifest is named',
    compareCandidate(base, extra).some((line) => line.includes('absent from the frozen manifest')),
  ]);
  const red = clone(base);
  red.signal.publishable = false;
  cases.push([
    'a red current signal fails the comparison',
    compareCandidate(base, red).some((line) => line.includes('not publishable')),
  ]);
  const frozenRed = clone(base);
  frozenRed.signal.publishable = false;
  cases.push([
    'a frozen manifest that was not publishable fails',
    compareCandidate(frozenRed, clone(base)).some((line) => line.includes('was not publishable')),
  ]);
  const badSchema = clone(base);
  badSchema.schema = 'cortex-release-candidate/0';
  cases.push([
    'a different schema fails',
    compareCandidate(badSchema, clone(base)).some((line) => line.includes('schema')),
  ]);
  cases.push([
    'two versions are refused',
    (() => {
      try {
        candidateOf([{ version: '0.1.0' }, { version: '0.1.1' }]);
        return false;
      } catch (error) {
        return String(error.message).includes('one version');
      }
    })(),
  ]);
  cases.push([
    'canonical JSON sorts object keys and keeps array order',
    canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }) === '{"a":[2,{"c":4,"d":3}],"b":1}',
  ]);
  const failed = cases.filter(([, ok]) => !ok);
  for (const [name, ok] of cases) {
    process.stdout.write(`  ${ok ? 'ok' : 'FAIL'}  ${name}\n`);
  }
  process.stdout.write(
    `release-candidate self-test: ${String(cases.length - failed.length)}/${String(cases.length)}\n`,
  );
  return failed.length === 0 ? 0 : 1;
}

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(
      'usage: node tools/release-candidate.mjs [--emit <path>] [--check <path>] [--json] [--self-test]\n',
    );
    return 0;
  }
  if (argv.includes('--self-test')) return selfTest();
  const at = argv.indexOf('--emit');
  const checkAt = argv.indexOf('--check');
  try {
    if (checkAt !== -1) {
      const file = argv[checkAt + 1];
      if (file === undefined) throw new Error('--check needs a path to a frozen release candidate');
      const committed = JSON.parse(readFileSync(file, 'utf8'));
      const current = buildCandidate(REPO);
      const drift = compareCandidate(committed, current);
      if (drift.length > 0) {
        process.stdout.write(`release candidate ${committed.candidate}: DRIFT\n`);
        for (const line of drift) process.stdout.write(`  ${line}\n`);
        return 1;
      }
      process.stdout.write(
        `release candidate ${committed.candidate}: matches (${String(current.artifacts.length)} package(s), ` +
          `${String(committed.signal.clauses.gatesPass.gates)} gate(s), publishable)\n`,
      );
      return 0;
    }
    const candidate = buildCandidate(REPO);
    if (at !== -1) {
      const file = argv[at + 1];
      if (file === undefined) throw new Error('--emit needs a path to write the manifest to');
      writeFileSync(file, `${JSON.stringify(candidate, null, 2)}\n`);
      process.stdout.write(`wrote ${file}\n`);
      return 0;
    }
    if (argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify(candidate, null, 2)}\n`);
    } else {
      process.stdout.write(renderCandidate(candidate));
    }
    return 0;
  } catch (error) {
    process.stderr.write(
      `release-candidate: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 2;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
