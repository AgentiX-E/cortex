/**
 * The published shape of the package: three entries, three dependency profiles.
 *
 * ## Why this file exists next to `tools/entry-guard.mjs`
 *
 * The guard is the build-time gate and covers every package at once. This file is the same walk
 * applied to the claim as a reader would state it, in the package that would have to change if the
 * claim stopped being true -- and it runs on every `pnpm test`, including on a machine where the
 * guard was not run. Both use `closure`/`forbiddenIn` from the guard, so there is one
 * implementation of "what does this entry reach"; a second one would disagree exactly when it
 * mattered.
 *
 * The specific thing being protected: importing `@agentix-e/cortex-ai` must not pull an ONNX
 * runtime and 90 MB of weights into a service that only talks to an HTTP provider, and importing
 * `./web` must not pull a `node:` builtin into a page. Both are one careless re-export away.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as localEntry from '../local/index.js';
import * as webEntry from '../web/index.js';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain .mjs tool with no declarations; the shapes are asserted below.
import { closure, forbiddenFilesIn, forbiddenIn } from '../../../../tools/entry-guard.mjs';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
  name: string;
  exports: Record<string, { types: string; import: string }>;
};

type Walk = { files: string[]; bare: string[]; bytes: number };

function walk(entry: string): Walk {
  return closure(join(PACKAGE_ROOT, entry)) as Walk;
}

describe('manifest', () => {
  it('is called cortex-ai', () => {
    expect(manifest.name).toBe('@agentix-e/cortex-ai');
  });

  it('publishes exactly four entries', () => {
    // Written out rather than derived: adding an entry is a deliberate act, and a fifth one would
    // need its own dependency story before it needs an `exports` key. `./agent` was the fourth, and
    // it is the reason this assertion is written this way -- the merge of `@agentix-e/cortex-agent`
    // into this package had to edit this line, which is the guard working rather than a nuisance.
    // Its dependency story: nothing. The subpath imports `cortex-core` and no adapter, no renderer
    // and no index, so it adds no edge to this package's manifest.
    expect(Object.keys(manifest.exports).sort()).toEqual(['.', './agent', './local', './web']);
  });

  it('points every entry at a file that exists', () => {
    for (const [key, target] of Object.entries(manifest.exports)) {
      const source = target.import.replace('./dist/', 'src/').replace(/\.js$/, '.ts');
      expect(existsSync(join(PACKAGE_ROOT, source)), `${key} -> ${source}`).toBe(true);
      expect(target.types.endsWith('.d.ts')).toBe(true);
    }
  });

  it('declares transformers as an optional peer rather than a dependency', () => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    };
    expect(pkg.dependencies?.['@huggingface/transformers']).toBeUndefined();
    expect(pkg.peerDependencies?.['@huggingface/transformers']).toBeDefined();
    expect(pkg.peerDependenciesMeta?.['@huggingface/transformers']?.optional).toBe(true);
  });
});

describe('the barrels a consumer actually imports', () => {
  it('./local carries the embedding, the loaders and the local reranker', () => {
    // Coverage of the barrel itself is not the point: an `exports` map that points at a file whose
    // default export is missing fails for the consumer and not for the build. Importing it here
    // means the build fails instead.
    expect(typeof localEntry.TransformersEmbedding).toBe('function');
    expect(typeof localEntry.createFeatureExtractor).toBe('function');
    expect(typeof localEntry.makeRerankPipelineFactory).toBe('function');
    expect(localEntry.DEFAULT_DTYPE).toBe('fp32');
    expect(typeof localEntry.CrossEncoderReranker).toBe('function');
  });

  it('./web carries the platform adapter and the probe', () => {
    expect(typeof webEntry.PlatformLanguageModelAdapter).toBe('function');
    expect(typeof webEntry.checkAvailability).toBe('function');
    expect(typeof webEntry.readPlatform).toBe('function');
  });
});

describe('import closures', () => {
  it('the root reaches no model runtime', () => {
    const result = walk('src/index.ts');
    expect(result.bare).not.toContain('@huggingface/transformers');
    expect(forbiddenIn(result.bare)).toEqual([]);
  });

  it('the local entry does reach it, which is what makes the root assertion mean something', () => {
    // The positive control. If this ever reports clean, the walk is broken and the assertion above
    // is measuring nothing -- the failure mode this project has already hit once, in a workflow
    // where `set -o pipefail` without `-e` made a crashed step report success.
    const result = walk('src/local/index.ts');
    expect(result.bare).toContain('@huggingface/transformers');
  });

  it('the web entry reaches neither a model runtime nor a node builtin', () => {
    const result = walk('src/web/index.ts');
    expect(result.bare).not.toContain('@huggingface/transformers');
    expect(forbiddenIn(result.bare)).toEqual([]);
  });

  it('pins the root closure at relative imports plus cortex-core and no node builtin', () => {
    // The number 14, the two core specifiers and the empty forbidden list are the contract a
    // non-ontology consumer pins (`packages/cortex-ai/CONSUMERS.md`). A new file added to the
    // graph changes the count deliberately and has to update the contract with it; a new specifier
    // fails here before it reaches a consumer's bundler. R228 added `src/observe.ts` to the root
    // closure, making it 14.
    const result = walk('src/index.ts');
    expect(result.files).toHaveLength(14);
    // R228: the observation decorators import the core observability subpath, so the root closure
    // names two specifiers, both inside the @agentix-e/cortex-core package.
    expect(result.bare).toEqual(['@agentix-e/cortex-core', '@agentix-e/cortex-core/observability']);
    expect(forbiddenIn(result.bare)).toEqual([]);
  });

  it('fails on a node builtin introduced anywhere in the graph, including through a relative import', () => {
    // The failure fixture: a throwaway entry whose relative dependency imports a builtin. Without
    // it the "no node builtin" assertion above could pass for the wrong reason if the walk ever
    // stopped following relative specifiers.
    const dir = mkdtempSync(join(tmpdir(), 'cortex-ai-closure-'));
    try {
      writeFileSync(join(dir, 'dependency.ts'), "import 'node:fs';\nexport const x = 1;\n");
      const fixture = join(dir, 'entry.ts');
      writeFileSync(fixture, "import { x } from './dependency.js';\nexport const y = x;\n");
      const result = closure(fixture) as Walk;

      expect(result.files).toHaveLength(2);
      expect(forbiddenIn(result.bare)).toEqual(['node:fs']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('neither offline entry carries the HTTP client, not even for a pure helper', () => {
    // Found by the guard's new file-level rule, in two passes. `parseJson` lived in
    // `llm/openai-compatible.ts` next to `retryableFetch`, and both offline entries imported it from
    // there; `CrossEncoderReranker` lived in `rerank/rerank.ts`, which does the same. Moving the
    // first made the guard name `retry.ts` again, which is how the second was found.
    //
    // The runtime count was zero in both cases (test/profile/network.mjs), and that is exactly why
    // this assertion exists: a dependency nobody calls is still a dependency, and a bundle is made
    // of dependencies. `./local`'s whole promise is that the sentence cannot leave the machine.
    for (const entry of ['src/local/index.ts', 'src/web/index.ts']) {
      const files = walk(entry).files.map((file) => file.slice(PACKAGE_ROOT.length + 1));
      const banned = forbiddenFilesIn(walk(entry).files, `packages/cortex-ai`, [
        'src/retry.ts',
        'src/llm/openai-compatible.ts',
      ]) as string[];
      expect(banned, `${entry}: ${files.join(', ')}`).toEqual([]);
    }
  });

  it('the file rule is not vacuous: it does see a file that is in the closure', () => {
    // A rule that matched nothing would pass every assertion above for the wrong reason -- the same
    // trap as a positive control that is never reached.
    const seen = forbiddenFilesIn(walk('src/local/index.ts').files, 'packages/cortex-ai', [
      'src/local/llm.ts',
    ]) as string[];
    expect(seen).toEqual(['src/local/llm.ts']);
  });

  it('the local entry is still browser-safe apart from the peer', () => {
    // `./local` is intended to run in a browser too (transformers.js has a web build), so a
    // `node:` import here would be a defect rather than a design choice.
    expect(forbiddenIn(walk('src/local/index.ts').bare)).toEqual([]);
  });
});
