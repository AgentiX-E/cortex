import { execFileSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { createBuiltinRegistry } from '../packages/cortex-io/dist/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * Measure the two product-surface readings the acceptance matrix declares.
 *
 * Shared by `acceptance-check.mjs` and `docs-crosscheck.mjs` so the two readers of one matrix cannot drift:
 * a count computed one way in the checker and another way in the document checker is the defect the matrix
 * itself exists to prevent, one layer up.
 */

let formats;
export function formatCoverage() {
  if (formats === undefined) {
    const rows = createBuiltinRegistry().capabilities();
    formats = new Set(rows.map((row) => row.formatId)).size;
  }
  return formats;
}

let portal;
export function portalCoverage() {
  if (portal !== undefined) return portal;
  try {
    const out = execFileSync(
      process.execPath,
      [path.join(HERE, 'portal-coverage.mjs'), '--json'],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(out);
    portal = typeof parsed.ok === 'number' ? parsed.ok : undefined;
  } catch {
    portal = undefined;
  }
  return portal;
}
