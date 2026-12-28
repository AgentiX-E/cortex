#!/usr/bin/env node
/**
 * Check that the numbers in the documents match the numbers the code produces.
 *
 *     node tools/docs-crosscheck.mjs [--root /workspace] [--list]
 *
 * ## The failure this prevents
 *
 * A measurement is written into a report, the code changes, the report keeps its number. Nobody notices because
 * nothing reads the report. Six months later a reviewer finds three documents quoting three values for one
 * metric and has no way to tell which was ever true.
 *
 * The fix is a marker: a document states a number **and its criterion id**, and this script recomputes the
 * criterion and compares. A marker whose value drifted fails the build, and the failure names the file, the line
 * and both numbers.
 *
 *     <!-- reading:K2 -->58.8%
 *
 * A marker is deliberately not hidden. It renders as nothing in a viewer that ignores comments, so a document
 * reads normally, and it is greppable for anyone who wants to audit the claim.
 *
 * ## What is not checked
 *
 * Prose. A sentence that says "about six in ten" cannot be compared with 58.8%, and pretending otherwise would
 * mean either a very clever parser or a lot of false failures. The markers cover the numbers a reader would
 * check; the prose is for the reader who wants the argument.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import {
  CRITERIA,
  attestationOf,
  currentOf,
  verdictOf,
} from '../packages/cortex-eval/dist/acceptance.js';
import {
  ablate,
  buildCases,
  pollutionGap,
  scoreArm,
} from '../packages/cortex-eval/dist/assumption-ablation.js';
import { candidates, locate } from './workspace-root.mjs';
import { formatCoverage, portalCoverage } from './surface-coverage.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');

const argv = process.argv.slice(2);
const flag = (name) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
// `rootFlag` is what the caller said and `root` is the developer default; only the first may reach the
// resolver, or every path would look explicitly rooted and the nested `cortex-docs` candidate would never
// be tried.
const rootFlag = flag('--root');
const root = rootFlag ?? path.resolve(REPO, '..');
const listOnly = argv.includes('--list');
const reviewHtml =
  flag('--html') ??
  process.env.CORTEX_REVIEW_HTML ??
  locate('cortex-docs/evidence/a3-review/review-remote.html', rootFlag) ??
  path.join(root, 'cortex-docs/evidence/a3-review/review-remote.html');

let setCache;
const controlledSet = () => {
  setCache ??= { cases: buildCases({ cascade: true }), rows: ablate() };
  return setCache;
};

let probeCache;
function probeReading(name) {
  if (probeCache === undefined) {
    if (!existsSync(reviewHtml)) {
      probeCache = null;
    } else {
      try {
        probeCache = JSON.parse(
          execFileSync(
            process.execPath,
            [path.join(REPO, 'tools/knowledge-probe.mjs'), '--html', reviewHtml, '--json'],
            { encoding: 'utf8' },
          ),
        );
      } catch {
        probeCache = null;
      }
    }
  }
  if (probeCache === null) return undefined;
  const map = {
    'strict-accepted': probeCache.strictAcceptedRate,
    'unresolved-markers': probeCache.unresolvedMarkers,
    'block-tokens': probeCache.tokens?.grouped,
    'naive-tokens': probeCache.tokens?.naive,
    'block-saving': probeCache.tokens?.saving,
  };
  return map[name];
}

/** The parsed evidence file, cached by path so one check parses each file once. */
const parsedEvidence = new Map();
function evidenceAt(relative) {
  if (parsedEvidence.has(relative)) return parsedEvidence.get(relative);
  const file = locate(relative, rootFlag);
  let parsed;
  if (file !== undefined) {
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      parsed = undefined;
    }
  }
  parsedEvidence.set(relative, parsed);
  return parsed;
}

function pluckRaw(value, key) {
  let cursor = value;
  for (const step of key.split('.')) {
    if (cursor === null || typeof cursor !== 'object' || !(step in cursor)) return undefined;
    cursor = cursor[step];
  }
  return cursor;
}

const resolve = {
  probe: probeReading,
  artifact: (relative, key) => {
    const parsed = evidenceAt(relative);
    if (parsed === undefined) return undefined;
    const found = pluckRaw(parsed, key);
    return typeof found === 'number' ? found : undefined;
  },
  // The two readers an attestation needs, and the reason this file carried no attestation check before:
  // `acceptance-check.mjs` had them and this one did not, so a row the checker prints `stale` showed as
  // `pass` here -- the two readers of one matrix disagreed about the row's state, which is the defect
  // this file exists to prevent one layer up.
  artifactRaw: (relative, key) => {
    const parsed = evidenceAt(relative);
    return parsed === undefined ? undefined : pluckRaw(parsed, key);
  },
  artifactExists: (relative) => evidenceAt(relative) !== undefined,
  formats: formatCoverage,
  portal: portalCoverage,
  arm: (name) => scoreArm(controlledSet().cases, name).accuracy,
  gap: () => {
    const { cases } = controlledSet();
    return scoreArm(cases, 'gated').accuracy - scoreArm(cases, 'flat').accuracy;
  },
  floor: () => pollutionGap(controlledSet().cases),
  leak: () => scoreArm(controlledSet().cases, 'gated').retiredServed,
  ablation: (removed) => controlledSet().rows.find((row) => row.removed === removed)?.accuracy,
};

/**
 * How a criterion writes its own number. The document must use the same form, or the comparison is a guess.
 *
 * A `count` is written as a whole number, matching `tools/acceptance-check.mjs`. The two renders existed as
 * two rules until `C1` arrived with a mean for a value: the checker printed `12105` and this file printed
 * `12104.99`, so one of the two documents in a checkout was always "wrong" and the disagreement was about
 * the formatter rather than about the measurement. A fractional count is not a reading -- there is no
 * fractional prompt token, and a mean quoted to two decimals implies a precision the division does not have.
 */
function render(criterion, value) {
  if (criterion.unit === 'ratio') return `${(100 * value).toFixed(1)}%`;
  if (criterion.unit === 'points') return `${(100 * value).toFixed(1)}pp`;
  // A mean over repetitions keeps its decimals; the paragraph above is about a mean whose decimals are an
  // artefact of a division, and `S17`'s 1.75 questions is the measurement itself.
  if (criterion.unit === 'count-mean') {
    return Number.isInteger(value) ? String(value) : value.toFixed(2);
  }
  return value.toFixed(0);
}

const readings = new Map();
for (const criterion of CRITERIA) {
  const value = currentOf(criterion, resolve);
  const stale = attestationOf(criterion, resolve);
  const evaluation = verdictOf(criterion, value === undefined ? null : value, stale);
  readings.set(criterion.id, {
    criterion,
    value: value === undefined ? null : value,
    rendered: value === undefined ? null : render(criterion, value),
    status: evaluation.status,
  });
}

if (listOnly) {
  const pad = (value, width) => String(value).padEnd(width);
  process.stdout.write('criterion  value      status  marker\n');
  for (const [id, entry] of readings) {
    process.stdout.write(
      `${pad(id, 11)}${pad(entry.rendered ?? '—', 11)}${pad(entry.status, 8)}<!-- reading:${id} -->${entry.rendered ?? ''}\n`,
    );
  }
  process.exit(0);
}

/**
 * Every markdown file the two repositories publish.
 *
 * `candidates` rather than `root`: on CI the documents repository is checked out **inside** this one
 * (`cortex/cortex-docs`), while a developer keeps it beside (`../cortex-docs`). Resolving only against
 * `root` made thirty of forty-five markers print `skipped` on the machine that runs the whole suite, and
 * `skipped (no value in this checkout)` was read as "CI has no documents repository" for several rounds
 * while the workflow had been checking it out all along. A skipped marker is a number nobody checks.
 */
function markdownFiles() {
  const roots = [path.join(REPO, 'docs'), ...candidates('cortex-docs/docs', rootFlag)];
  const found = [];
  for (const dir of [...new Set(roots)]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      if (statSync(file).isFile() && name.endsWith('.md')) found.push(file);
    }
  }
  return found;
}

const MARKER = /<!--\s*reading:([A-Z0-9]+)\s*-->\s*([^\n]*)/g;
const problems = [];
const skipped = [];
let markers = 0;

for (const file of markdownFiles()) {
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(MARKER)) {
    markers += 1;
    const [, id, tail] = match;
    const line = text.slice(0, match.index).split('\n').length;
    const entry = readings.get(id);
    if (entry === undefined) {
      problems.push({
        file,
        line,
        id,
        claimed: tail.trim(),
        actual: null,
        why: 'no such criterion',
      });
      continue;
    }
    if (entry.rendered === null) {
      // Not a mismatch: in an environment without the evidence (a bare checkout, CI without the documents
      // repository) a criterion has no value, and comparing a document against "no value" would fail every
      // documented number at once. Reported as skipped so the count is visible rather than silently zero.
      skipped.push({ file, line, id, claimed: tail.trim() });
      continue;
    }
    // Take the leading number-with-unit rather than the first whitespace-delimited token: a Chinese sentence
    // runs straight into the value, so `81.0%（405/500）` is one token and the comparison would fail on prose
    // rather than on the number.
    const leading = tail.trim().match(/^-?[\d.]+(?:%|pp)?/);
    const claimed = leading === null ? (tail.trim().split(/[\s|]/)[0] ?? '') : leading[0];
    if (claimed !== entry.rendered) {
      problems.push({
        file,
        line,
        id,
        claimed,
        actual: entry.rendered,
        why: 'document and code disagree',
      });
    }
  }
}

const relative = (file) => path.relative(root, file);

const verified = markers - skipped.length - problems.length;

if (problems.length === 0) {
  process.stdout.write(
    `docs cross-check: ${verified} of ${markers} marker(s) verified against the code` +
      `${skipped.length === 0 ? '' : `, ${skipped.length} skipped (no value in this checkout)`} — ` +
      `${markdownFiles().length} document(s) scanned\n`,
  );
  if (markers === 0) {
    process.stdout.write(
      '  note: no markers found — the check passed vacuously. Run with --list to see the markers a document should carry.\n',
    );
  }
  if (verified === 0 && skipped.length > 0) {
    process.stdout.write(
      '  note: nothing was verified in this environment. The evidence for those criteria lives in the paired\n' +
        '  documents repository, so this checkout can only confirm that the markers are well formed.\n',
    );
    for (const entry of skipped) {
      process.stdout.write(`    ${relative(entry.file)}:${entry.line}  ${entry.id}\n`);
    }
  }
  process.exit(0);
}

process.stdout.write(`docs cross-check: ${problems.length} of ${markers} marker(s) disagree\n\n`);
for (const problem of problems) {
  process.stdout.write(`  ${relative(problem.file)}:${problem.line}  ${problem.id}\n`);
  process.stdout.write(`    document: ${problem.claimed || '(empty)'}\n`);
  process.stdout.write(`    code:     ${problem.actual ?? '(no value)'}\n`);
  process.stdout.write(`    ${problem.why}\n\n`);
}
process.exit(1);
