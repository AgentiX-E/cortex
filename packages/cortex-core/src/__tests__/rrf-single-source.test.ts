/**
 * The reciprocal-rank constant has exactly one definition, and every fusion consumer defaults to
 * it. This is a source-level guard rather than a behavioural one because the drift it prevents is
 * structural: `k = 60` and `k = DEFAULT_RRF_K` compute identically while the constant is 60, so no
 * runtime assertion can tell a caller who will follow a future change of the constant from one who
 * will silently keep the old number. The harness and the product must measure the same fusion.
 *
 * A fixture would test the text I wrote against files I wrote; this reads the three real source
 * files, so it makes a claim about this checkout and fails on a bare-literal regression anywhere.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(__dirname, '../../../..');

function source(relative: string): string {
  return readFileSync(resolve(REPO_ROOT, relative), 'utf8');
}

/** A function's parameter block, from its signature to the opening brace of its body. */
function signature(src: string, name: string): string {
  const start = src.indexOf(`function ${name}`);
  expect(start, `${name} not found`).toBeGreaterThanOrEqual(0);
  const brace = src.indexOf('{', start);
  expect(brace, `${name} has no body`).toBeGreaterThan(start);
  return src.slice(start, brace);
}

describe('one reciprocal-rank constant across harness and product', () => {
  it('is defined once, at the literature value, in cortex-core', () => {
    const fuse = source('packages/cortex-core/src/retrieval/fuse.ts');
    const definitions = fuse.match(/export const DEFAULT_RRF_K\s*=\s*\d+/g) ?? [];
    expect(definitions).toEqual(['export const DEFAULT_RRF_K = 60']);
  });

  it('has cortex-core fusion defaulting to the constant, not a bare literal', () => {
    const fuse = source('packages/cortex-core/src/retrieval/fuse.ts');
    for (const name of ['reciprocalRankFusion', 'fuseWithScores']) {
      expect(signature(fuse, name)).toMatch(/k\s*=\s*DEFAULT_RRF_K/);
    }
  });

  it('has the evaluation harness defaulting to the same constant', () => {
    const retrieval = source('packages/cortex-eval/src/retrieval.ts');
    expect(signature(retrieval, 'reciprocalRankFusion')).toMatch(/k\s*=\s*DEFAULT_RRF_K/);
    // No second bare default survives in the harness.
    expect(signature(retrieval, 'reciprocalRankFusion')).not.toMatch(/k\s*=\s*60\b/);
  });

  it('has the product search index consuming the imported constant, not a local copy', () => {
    const index = source('packages/cortex-memory/src/retrieval/search-index.ts');
    // It imports the single constant from cortex-core.
    expect(index).toMatch(/DEFAULT_RRF_K,[\s\S]*?from '@agentix-e\/cortex-core'/);
    // It no longer carries its own `const DEFAULT_RRF_K = 60` shadow.
    expect(index).not.toMatch(/const\s+DEFAULT_RRF_K\s*=\s*\d+/);
  });
});
