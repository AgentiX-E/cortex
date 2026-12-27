/**
 * Tests for the export census.
 *
 * The properties under test are the ones that decide whether the census is
 * trustworthy, because a census that over-reports gets ignored and one that
 * under-reports finds nothing:
 *
 *   1. It must not count a test file as a caller. If it does, every symbol looks
 *      called and the tool is blind to exactly the defect it exists to find.
 *   2. It must not count a barrel re-export as a caller. Every public symbol is
 *      in a barrel, so counting them makes the census vacuous.
 *   3. It must not count the declaring file. A recursive or self-helping symbol
 *      is not thereby reachable.
 *   4. It must match whole identifiers. `norm` must not be satisfied by
 *      `normalize`, or the census reports near-zero orphans on a codebase full
 *      of them.
 *   5. It must search repository-wide, not per-package, or every cross-package
 *      use reads as an orphan.
 *   6. It must separate "used only inside its own file" from "used nowhere at
 *      all". 235 orphans and 0 defects were the same number until it did, and
 *      the 31 names nothing refers to anywhere were invisible in both readings.
 *
 * Each of 1-6 is asserted against a concrete, minimal fixture rather than the
 * live repository, so a failure says which rule broke rather than which file
 * moved.
 */
import { describe, it, expect } from 'vitest';
import {
  isSourceFile,
  isTestFile,
  isBarrelFile,
  isCallerOnlyFile,
  isInstrumentFile,
  extractExportedSymbols,
  countCallers,
  identifierPattern,
  stripComments,
  stripStringContent,
  censusPackage,
  buildCensusReport,
  listOrphans,
  listReferencedLocally,
  listUnreferenced,
  packageOf,
  type ExportedSymbol,
} from '../export-census.js';

/** A file fixture: path plus text. */
function file(path: string, text: string): { path: string; text: string } {
  return { path, text };
}

/** Packs one symbol list and file list through `countCallers` and returns the entry. */
function entryFor(
  symbol: ExportedSymbol,
  files: readonly { readonly path: string; readonly text: string }[],
) {
  const [entry] = countCallers([symbol], files);
  if (entry === undefined) throw new Error('countCallers returned nothing for one symbol');
  return entry;
}

/**
 * A call site: a file that imports `name` from `declaring`, then uses it.
 *
 * The fixtures below were written as bare mentions, and they passed until the
 * census started requiring the import -- the change registered as `P1-census` in
 * `docs/AUDIT-CENSUS-CALLER-BY-NAME.md`. A fixture that only spells the name is a
 * fixture *of the defect*, so the shape is named once here and no test has to
 * spell it out.
 */
function callSite(
  path: string,
  body: string,
  declaring: string = SUBJECT.file,
  name = 'fuseRerank',
): { path: string; text: string } {
  return file(path, `import { ${name} } from '${relativeTo(path, declaring)}';\n${body}`);
}

/** A relative import specifier from one fixture path to another. */
function relativeTo(from: string, to: string): string {
  const fromDir = from.split('/').slice(0, -1);
  const toParts = to.replace(/\.ts$/, '.js').split('/');
  const toDir = toParts.slice(0, -1);
  let common = 0;
  while (common < fromDir.length && common < toDir.length && fromDir[common] === toDir[common]) {
    common += 1;
  }
  const up = fromDir.length - common;
  const tail = [...new Array(up).fill('..'), ...toParts.slice(common)].join('/');
  // A sibling import is written `./x.js`, not `x.js`: without the prefix it reads
  // as a bare specifier and the resolver -- correctly -- finds no module.
  return tail.startsWith('..') ? tail : `./${tail}`;
}

const SUBJECT: ExportedSymbol = {
  name: 'fuseRerank',
  file: 'packages/cortex-core/src/retrieval/rerank.ts',
  line: 116,
  kind: 'function',
};

describe('path classification', () => {
  it('recognises only TypeScript as source', () => {
    expect(isSourceFile('packages/a/src/b.ts')).toBe(true);
    expect(isSourceFile('packages/a/src/b.tsx')).toBe(true);
    expect(isSourceFile('packages/a/src/b.js')).toBe(false);
    expect(isSourceFile('packages/a/src/b.md')).toBe(false);
  });

  it('treats only .mjs as a caller that declares nothing', () => {
    // `tools/*.mjs` consume the packages through `dist`; they call symbols but
    // cannot declare TypeScript ones.
    expect(isCallerOnlyFile('tools/export-census.mjs')).toBe(true);
    expect(isCallerOnlyFile('tools/read-b7-criterion.mjs')).toBe(true);
    expect(isCallerOnlyFile('packages/a/src/b.ts')).toBe(false);
    expect(isCallerOnlyFile('tools/rebuild-baseline.py')).toBe(false);
  });

  it('counts a tool script as a caller so an exported API is not mislabelled orphaned', () => {
    // THE REGRESSION TEST for the caller-only extension. Without it, every
    // symbol the CLI imports reads as orphaned and the gate flags its own
    // tooling.
    const entry = countCallers(
      [
        {
          name: 'censusPackage',
          file: 'packages/cortex-core/src/export-census.ts',
          line: 277,
          kind: 'function',
        },
      ],
      [
        file('packages/cortex-core/src/export-census.ts', 'export function censusPackage() {}'),
        file(
          'tools/export-census.mjs',
          "import { censusPackage } from '../packages/cortex-core/dist/export-census.js';",
        ),
      ],
    )[0];
    expect(entry?.callerCount).toBe(1);
    expect(entry?.callers).toEqual(['tools/export-census.mjs']);
  });

  it('recognises both test conventions in use', () => {
    // A `__tests__` directory and a `.test.ts` suffix are both in use in this
    // repository. Checking only one would miss real tests and count them as
    // production callers.
    expect(isTestFile('packages/a/src/__tests__/b.test.ts')).toBe(true);
    expect(isTestFile('packages/a/src/b.test.ts')).toBe(true);
    expect(isTestFile('packages/a/src/b.spec.ts')).toBe(true);
    // A `__tests__` directory with a non-suffixed name is still a test.
    expect(isTestFile('packages/a/src/__tests__/helpers.ts')).toBe(true);
    // And a production file whose name merely contains "test" is not.
    expect(isTestFile('packages/a/src/latest.ts')).toBe(false);
    expect(isTestFile('packages/a/src/protest.ts')).toBe(false);
    expect(isTestFile('packages/a/src/contest.ts')).toBe(false);
  });

  it('recognises the third convention: a package-root test directory', () => {
    // `packages/<pkg>/test/**` holds probe scripts in four packages, and until this
    // rule existed every one of them counted as a **product caller** -- which is the
    // single fact the capability ledger derives its `product` verdict from (§19.6).
    expect(isTestFile('packages/cortex-ai/test/profile/run.ts')).toBe(true);
    expect(isTestFile('packages/cortex-storage/test/browser/probe.ts')).toBe(true);
    expect(isTestFile('packages/cortex-core/test/echo/x.ts')).toBe(true);
    // Matched at the package root, not on any `test/` segment: a source directory that
    // happens to be called `test` is source, and treating it as disposable is the
    // permissive direction of the same mistake.
    expect(isTestFile('packages/a/src/test/x.ts')).toBe(false);
    expect(isTestFile('packages/a/srctest/x.ts')).toBe(false);
    // A file named `test.ts` at the package root is a module, not a directory.
    expect(isTestFile('packages/a/test.ts')).toBe(false);
  });

  it('recognises a barrel', () => {
    expect(isBarrelFile('packages/a/src/index.ts')).toBe(true);
    expect(isBarrelFile('packages/a/src/index.tsx')).toBe(true);
    expect(isBarrelFile('packages/a/src/indexer.ts')).toBe(false);
  });

  it('attributes a path to its workspace package', () => {
    expect(packageOf('packages/cortex-core/src/x.ts')).toBe('cortex-core');
    expect(packageOf('packages/cortex-eval/src/deep/nested/x.ts')).toBe('cortex-eval');
    // Outside `packages/` there is no package; reporting '' is better than
    // guessing, so an unexpected layout is visible rather than silently merged.
    expect(packageOf('tools/export-census.mjs')).toBe('');
    expect(packageOf('packages/')).toBe('');
  });
});

describe('extracting exported symbols', () => {
  it('finds every declaration form this repository uses', () => {
    const source = [
      'export function alpha(): void {}',
      'export async function beta(): Promise<void> {}',
      'export class Gamma {}',
      'export abstract class Delta {}',
      'export interface Epsilon {}',
      'export type Zeta = string;',
      'export enum Eta { A }',
      'export const theta = 1;',
      'export let iota = 2;',
      'export var kappa = 3;',
    ].join('\n');
    const names = extractExportedSymbols(source, 'packages/a/src/x.ts').map((s) => s.name);
    expect(names).toEqual([
      'alpha',
      'beta',
      'Gamma',
      'Delta',
      'Epsilon',
      'Zeta',
      'Eta',
      'theta',
      'iota',
      'kappa',
    ]);
  });

  it('records the kind and the 1-based line of each declaration', () => {
    const source = [
      '// a comment',
      'export const first = 1;',
      '',
      'export interface Second {}',
    ].join('\n');
    const symbols = extractExportedSymbols(source, 'packages/a/src/x.ts');
    expect(symbols).toEqual([
      { name: 'first', file: 'packages/a/src/x.ts', line: 2, kind: 'const' },
      { name: 'Second', file: 'packages/a/src/x.ts', line: 4, kind: 'interface' },
    ]);
  });

  it('does not invent a symbol from a re-export', () => {
    // `export { x } from './y'` re-exports a symbol declared elsewhere. Recording
    // it here would double-count the name: once at its declaration and once at
    // every barrel that forwards it.
    const source = "export { alpha } from './alpha.js';\nexport * from './beta.js';";
    expect(extractExportedSymbols(source, 'packages/a/src/index.ts')).toEqual([]);
  });

  it('does not invent a symbol from a default export', () => {
    // A default export has no name a consumer must use, so a name-based census
    // cannot follow it. Recording the local name would be a guess.
    expect(extractExportedSymbols('export default function () {}', 'packages/a/src/x.ts')).toEqual(
      [],
    );
    expect(extractExportedSymbols('export default 1;', 'packages/a/src/x.ts')).toEqual([]);
  });

  it("does not read a declaration inside an ambient module as this package's export", () => {
    // `packages/cortex-ai/src/local/huggingface-transformers.d.ts` declares the
    // slice of an *optional peer* the package uses. Those names (`env`,
    // `pipeline`, `AutoTokenizer`) belong to `@huggingface/transformers`, not to
    // cortex-ai, and counting them as exports made the census report four
    // ambient names in a package that does not export them -- each with whatever
    // caller happened to mention the word.
    const source = [
      "declare module '@huggingface/transformers' {",
      '  export function pipeline(task: string): unknown;',
      '  export const env: { remoteHost: string };',
      '  export class AutoTokenizer {}',
      '}',
    ].join('\n');
    expect(extractExportedSymbols(source, 'packages/x/src/peer.d.ts')).toEqual([]);
  });

  it('still reads a declaration after an ambient module block closes', () => {
    const source = [
      "declare module 'peer' {",
      '  export const env: unknown;',
      '}',
      'export function real(): void {}',
    ].join('\n');
    const symbols = extractExportedSymbols(source, 'packages/x/src/peer.d.ts');
    // Line number preserved from the original text, so a failure names the right
    // place even though a whole block was skipped.
    expect(symbols.map((symbol) => [symbol.name, symbol.line])).toEqual([['real', 4]]);
  });

  it('reads an `export declare` outside any ambient block', () => {
    const source = 'export declare function typed(x: number): string;\n';
    expect(extractExportedSymbols(source, 'packages/x/src/types.d.ts').map((s) => s.name)).toEqual([
      'typed',
    ]);
  });

  it('ignores a mention of a declaration inside a string or a comment', () => {
    const source = [
      '// export const commented = 1;',
      'const text = "export const quoted = 1;";',
      'export const real = 1;',
    ].join('\n');
    const names = extractExportedSymbols(source, 'packages/a/src/x.ts').map((s) => s.name);
    // The quoted one is mid-line so no anchor; the commented one is anchored by
    // `//` before `export`, which the leading-whitespace-only anchor rejects.
    expect(names).toEqual(['real']);
  });
});

describe('counting callers', () => {
  it('counts a non-test source file that references the symbol', () => {
    const entry = entryFor(SUBJECT, [
      file(SUBJECT.file, 'export function fuseRerank() {}'),
      callSite('packages/cortex-eval/src/use.ts', 'fuseRerank();'),
    ]);
    expect(entry.callerCount).toBe(1);
    expect(entry.callers).toEqual(['packages/cortex-eval/src/use.ts']);
  });

  it('does NOT count a test file, which is the blindness this exists to remove', () => {
    // The B7 producer was reachable from its own unit tests and nowhere else.
    // If tests counted as callers, that state would read as healthy.
    const entry = entryFor(SUBJECT, [
      file(SUBJECT.file, 'export function fuseRerank() {}'),
      file(
        'packages/cortex-core/src/__tests__/rerank.test.ts',
        "import { fuseRerank } from '../rerank.js';",
      ),
      callSite('packages/cortex-core/src/rerank.test.ts', 'fuseRerank();'),
    ]);
    expect(entry.callerCount).toBe(0);
    expect(entry.callers).toEqual([]);
  });

  it('does NOT count a barrel re-export, or the census would be vacuous', () => {
    const entry = entryFor(SUBJECT, [
      file(SUBJECT.file, 'export function fuseRerank() {}'),
      file(
        'packages/cortex-core/src/index.ts',
        "export { fuseRerank } from './retrieval/rerank.js';",
      ),
    ]);
    expect(entry.callerCount).toBe(0);
  });

  it('does NOT count the declaring file itself', () => {
    // A function called only by its own neighbour in the same file is still
    // unreachable from outside, and a recursive function calls itself.
    const entry = entryFor(SUBJECT, [
      file(SUBJECT.file, 'export function fuseRerank() { return fuseRerank(); }'),
    ]);
    expect(entry.callerCount).toBe(0);
  });

  it('searches across package boundaries, not only the declaring package', () => {
    // THE REGRESSION TEST for the scoping flaw. `BruteForceVectorIndex` is
    // exported by cortex-core and called only by cortex-eval. A per-package
    // census reported it as an orphan.
    const entry = countCallers(
      [
        {
          name: 'BruteForceVectorIndex',
          file: 'packages/cortex-core/src/vector/brute-force.ts',
          line: 11,
          kind: 'class',
        },
      ],
      [
        file(
          'packages/cortex-core/src/vector/brute-force.ts',
          'export class BruteForceVectorIndex {}',
        ),
        // The barrel hop, which `P1-census` names as the thing that must keep
        // working: `cortex-eval` imports the package, not the file, so a rule
        // that stopped at the specifier would lose all 118 cross-package uses.
        file('packages/cortex-core/src/index.ts', "export * from './vector/brute-force.js';"),
        file(
          'packages/cortex-eval/src/embedding-memory.ts',
          "import { BruteForceVectorIndex } from '@agentix-e/cortex-core';",
        ),
      ],
    )[0];
    expect(entry?.callerCount).toBe(1);
    expect(entry?.callers).toEqual(['packages/cortex-eval/src/embedding-memory.ts']);
  });

  it('searches across package boundaries through censusPackage, not only countCallers', () => {
    // This is the test the scoping flaw actually needed. The census above drives
    // `countCallers` directly, so it passes even when `censusPackage` narrows the
    // caller search back to the declaring package — which is the bug that
    // shipped and produced 118 false orphans on the live repository. Verified by
    // mutation: reverting `censusPackage` to `countCallers(symbols, own)` leaves
    // the previous test green and turns this one red.
    const files = [
      file('packages/core/src/a.ts', 'export function helper() {}'),
      callSite('packages/eval/src/b.ts', 'helper();', 'packages/core/src/a.ts', 'helper'),
    ];
    const core = censusPackage('core', files);
    expect(core.entries.map((e) => [e.symbol.name, e.callerCount])).toEqual([['helper', 1]]);
  });

  it('de-duplicates a symbol referenced several times in one file', () => {
    const entry = entryFor(SUBJECT, [
      file(SUBJECT.file, 'export function fuseRerank() {}'),
      callSite('packages/cortex-eval/src/use.ts', 'fuseRerank();\nfuseRerank();\nfuseRerank();'),
    ]);
    // One caller, not three: the question is "does any non-test code mention
    // this", and a file is mentioned or not.
    expect(entry.callerCount).toBe(1);
  });

  it('sorts callers so the report is stable across filesystems', () => {
    const entry = entryFor(SUBJECT, [
      file(SUBJECT.file, 'export function fuseRerank() {}'),
      callSite('packages/z/src/c.ts', 'fuseRerank();'),
      callSite('packages/a/src/a.ts', 'fuseRerank();'),
      callSite('packages/m/src/b.ts', 'fuseRerank();'),
    ]);
    expect(entry.callers).toEqual([
      'packages/a/src/a.ts',
      'packages/m/src/b.ts',
      'packages/z/src/c.ts',
    ]);
  });

  it('reports every symbol it is given, in the order given', () => {
    const symbols: ExportedSymbol[] = [
      { name: 'used', file: 'packages/a/src/x.ts', line: 1, kind: 'function' },
      { name: 'unused', file: 'packages/a/src/x.ts', line: 2, kind: 'function' },
    ];
    const entries = countCallers(symbols, [
      file('packages/a/src/x.ts', 'export function used() {}\nexport function unused() {}'),
      callSite('packages/a/src/y.ts', 'used();', 'packages/a/src/x.ts', 'used'),
    ]);
    expect(entries.map((e) => [e.symbol.name, e.callerCount])).toEqual([
      ['used', 1],
      ['unused', 0],
    ]);
  });

  it('does NOT count a name printed by a tool, which is how Comparability left the ledger', () => {
    // THE REGRESSION TEST. `tools/competitor-ledger.mjs` prints the sentence
    // "Comparability is a five-tuple…" as a line of user-facing output. The tool
    // imports nothing from cortex-eval. Counting that sentence as a caller moved
    // the orphan population from 396 to 395 without a code change, which is a
    // ledger shrinking because somebody wrote a sentence — the exact failure the
    // standing audit against a silently shrinking denominator exists to catch.
    const entry = entryFor(
      {
        name: 'Comparability',
        file: 'packages/cortex-eval/src/competitor.ts',
        line: 1,
        kind: 'type',
      },
      [
        file(
          'packages/cortex-eval/src/competitor.ts',
          'export type Comparability = { readonly same: boolean };',
        ),
        file(
          'tools/competitor-ledger.mjs',
          "lines.push('Comparability is a five-tuple: dataset | variant | answer model.');",
        ),
      ],
    );
    expect(entry.callerCount).toBe(0);
    expect(entry.callers).toEqual([]);
  });

  it('still counts a call made inside a template substitution', () => {
    // The counterweight, and the reason the fix blanks bodies rather than
    // literals wholesale. `hashText` is called six times in this shape; treating
    // template literals as opaque text would report a live helper as dead.
    const entry = entryFor(
      { name: 'hashText', file: 'packages/cortex-eval/src/hash.ts', line: 1, kind: 'function' },
      [
        file(
          'packages/cortex-eval/src/hash.ts',
          'export function hashText(t: string): string { return t; }',
        ),
        callSite(
          'packages/cortex-eval/src/use.ts',
          'const key = `t-${hashText(turn)}`;',
          'packages/cortex-eval/src/hash.ts',
          'hashText',
        ),
      ],
    );
    expect(entry.callerCount).toBe(1);
  });

  it('does NOT count a name that appears only in a prompt string', () => {
    // The prompt text is the largest body of prose in this repository, and it
    // names concepts constantly. A concept type must not be kept alive by being
    // explained to a model.
    const entry = entryFor(
      { name: 'Ablation', file: 'packages/cortex-eval/src/report.ts', line: 1, kind: 'type' },
      [
        file(
          'packages/cortex-eval/src/report.ts',
          'export type Ablation = { readonly arm: string };',
        ),
        file(
          'packages/cortex-eval/src/prompt.ts',
          "export const SYSTEM = 'Report every Ablation you ran, one line each.';",
        ),
      ],
    );
    expect(entry.callerCount).toBe(0);
  });

  it('reuses one preparation for a file list measured twice', () => {
    // The token index and import closure are memoised per list identity; a second
    // measurement of the same list must return the same census rather than a
    // stale or empty one.
    const files = [file(SUBJECT.file, 'export function fuseRerank() {}')];
    const first = countCallers([SUBJECT], files);
    const second = countCallers([SUBJECT], files);
    expect(second).toEqual(first);
    expect(second[0]?.callerCount).toBe(0);
  });

  it('keeps the pattern scan for a name outside the token alphabet', () => {
    // A Unicode identifier is not one token for the lookup index; the fallback
    // still finds the caller that imports and uses it.
    const entry = countCallers(
      [
        {
          name: 'naïve',
          file: 'packages/a/src/naïve.ts',
          line: 1,
          kind: 'function',
        },
      ],
      [
        file('packages/a/src/naïve.ts', 'export function naïve() {}'),
        callSite('packages/a/src/use.ts', 'naïve();', 'packages/a/src/naïve.ts', 'naïve'),
        file('packages/a/src/other.ts', 'export const unrelated = 1;'),
      ],
    )[0];
    expect(entry?.callerCount).toBe(1);
    expect(entry?.callers).toEqual(['packages/a/src/use.ts']);
  });
});

describe('partitioning callers into product and instrument', () => {
  it('names the two trees that are the instrument', () => {
    // The definition is one line and every other assertion rests on it, so it is
    // tested directly rather than inferred from a caller list.
    expect(isInstrumentFile('tools/capability-ledger.mjs')).toBe(true);
    expect(isInstrumentFile('packages/cortex-eval/src/judge.ts')).toBe(true);
    expect(isInstrumentFile('packages/cortex-memory/src/memory.ts')).toBe(false);
    expect(isInstrumentFile('packages/cortex-core/src/export-census.ts')).toBe(false);
    // A path that merely carries the word, in a product package, is product.
    expect(isInstrumentFile('packages/cortex-core/src/tools/helpers.ts')).toBe(false);
  });

  it('classifies a tool script as an instrument caller and not a product one', () => {
    const entry = entryFor(SUBJECT, [
      file(SUBJECT.file, 'export function fuseRerank() {}'),
      callSite('tools/prompt-anatomy.mjs', 'fuseRerank();'),
    ]);
    // The symbol still has a caller, so the orphan ledger does not move. That is
    // deliberate and it is exactly why the partition has to exist: "called by
    // something" and "called by the product" are different facts, and only the
    // second one says a customer can reach the capability.
    expect(entry.callerCount).toBe(1);
    expect(entry.productCallers).toEqual([]);
    expect(entry.instrumentCallers).toEqual(['tools/prompt-anatomy.mjs']);
  });

  it('classifies a cortex-eval source file as an instrument caller', () => {
    const entry = entryFor(SUBJECT, [
      file(SUBJECT.file, 'export function fuseRerank() {}'),
      callSite('packages/cortex-eval/src/bench/run-ablation.ts', 'fuseRerank();'),
    ]);
    expect(entry.productCallers).toEqual([]);
    expect(entry.instrumentCallers).toEqual(['packages/cortex-eval/src/bench/run-ablation.ts']);
  });

  it('keeps a product caller when both sides call the symbol', () => {
    const entry = entryFor(SUBJECT, [
      file(SUBJECT.file, 'export function fuseRerank() {}'),
      callSite('packages/cortex-memory/src/memory.ts', 'fuseRerank();'),
      callSite('tools/prompt-anatomy.mjs', 'fuseRerank();'),
    ]);
    expect(entry.callerCount).toBe(2);
    expect(entry.productCallers).toEqual(['packages/cortex-memory/src/memory.ts']);
    expect(entry.instrumentCallers).toEqual(['tools/prompt-anatomy.mjs']);
  });

  it('partitions every caller: the two lists are `callers`, split', () => {
    // A property rather than an example, because the failure it prevents is a
    // caller that lands in neither list -- a symbol the product cannot reach and
    // the instrument is not credited with either, which reads as dead code.
    const entry = entryFor(SUBJECT, [
      file(SUBJECT.file, 'export function fuseRerank() {}'),
      callSite('packages/cortex-memory/src/a.ts', 'fuseRerank();'),
      callSite('packages/cortex-eval/src/b.ts', 'fuseRerank();'),
      callSite('tools/c.mjs', 'fuseRerank();'),
      callSite('packages/cortex-storage/src/d.ts', 'fuseRerank();'),
    ]);
    expect([...(entry.productCallers ?? []), ...(entry.instrumentCallers ?? [])].sort()).toEqual([
      ...entry.callers,
    ]);
    expect((entry.productCallers ?? []).length + (entry.instrumentCallers ?? []).length).toBe(
      entry.callerCount,
    );
  });

  it('reports the DisclosureSession shape: three callers, none of them product', () => {
    // THE FINDING THIS PARTITION EXISTS FOR. `DisclosureSession` is exported,
    // fully tested, and instantiated nowhere in the product; its three callers
    // are `tools/a3-review.mjs`, `tools/erasure-census.mjs` and
    // `tools/triage-demo.mjs`. Before the partition, the census read that as a
    // called symbol and the boundary breach was invisible to the gate that was
    // built to see boundary breaches.
    const entry = entryFor(
      {
        name: 'DisclosureSession',
        file: 'packages/cortex-memory/src/disclosure/session.ts',
        line: 98,
        kind: 'class',
      },
      [
        file(
          'packages/cortex-memory/src/disclosure/session.ts',
          'export class DisclosureSession {}',
        ),
        callSite(
          'tools/a3-review.mjs',
          'new DisclosureSession({});',
          'packages/cortex-memory/src/disclosure/session.ts',
          'DisclosureSession',
        ),
        callSite(
          'tools/erasure-census.mjs',
          'new DisclosureSession({});',
          'packages/cortex-memory/src/disclosure/session.ts',
          'DisclosureSession',
        ),
        callSite(
          'tools/triage-demo.mjs',
          'new DisclosureSession({});',
          'packages/cortex-memory/src/disclosure/session.ts',
          'DisclosureSession',
        ),
      ],
    );
    expect(entry.callerCount).toBe(3);
    expect(entry.productCallers).toEqual([]);
    expect(entry.instrumentCallers).toHaveLength(3);
  });

  it('leaves both lists empty for an orphan', () => {
    const entry = entryFor(SUBJECT, [file(SUBJECT.file, 'export function fuseRerank() {}')]);
    expect(entry.callerCount).toBe(0);
    expect(entry.productCallers).toEqual([]);
    expect(entry.instrumentCallers).toEqual([]);
  });

  it('counts the boundary breach apart from the instrument owning its own code', () => {
    // The number the boundary argument never had. An orphan is unreachable by
    // anybody; an instrument-only export IS reachable, by the harness. Summing
    // them would overstate the dead code and understate the breach.
    const symbols: ExportedSymbol[] = [
      { name: 'calledByProduct', file: 'packages/a/src/x.ts', line: 1, kind: 'function' },
      { name: 'calledByHarness', file: 'packages/a/src/x.ts', line: 2, kind: 'function' },
      { name: 'calledByNobody', file: 'packages/a/src/x.ts', line: 3, kind: 'function' },
      {
        name: 'harnessInternal',
        file: 'packages/cortex-eval/src/harness-internal.ts',
        line: 1,
        kind: 'function',
      },
    ];
    const report = buildCensusReport([
      {
        packageName: 'a',
        entries: countCallers(symbols, [
          file(
            'packages/a/src/x.ts',
            ['calledByProduct() {}', 'calledByHarness() {}', 'calledByNobody() {}'].join('\n'),
          ),
          callSite(
            'packages/a/src/y.ts',
            'calledByProduct();',
            'packages/a/src/x.ts',
            'calledByProduct',
          ),
          callSite(
            'packages/cortex-eval/src/z.ts',
            'calledByHarness();',
            'packages/a/src/x.ts',
            'calledByHarness',
          ),
          file('packages/cortex-eval/src/harness-internal.ts', 'harnessInternal();'),
          callSite(
            'packages/cortex-eval/src/other.ts',
            'harnessInternal();',
            'packages/cortex-eval/src/harness-internal.ts',
            'harnessInternal',
          ),
        ]),
      },
    ]);
    expect(report.orphanCount).toBe(1);
    // Both instrument-only symbols are counted here...
    expect(report.instrumentOnlyCount).toBe(2);
    // ...and only the one declared in a product package is the breach. The other
    // is the harness calling the harness, which is the harness working.
    expect(report.productInstrumentOnlyCount).toBe(1);
  });
});

describe('resolving what a caller can see', () => {
  /** One fixture tree, with every import shape this repository actually uses. */
  function tree(): { path: string; text: string }[] {
    return [
      file(
        'packages/a/src/index.ts',
        ["export * from './deep/thing.js';", "export { plain } from './plain.js';"].join('\n'),
      ),
      file('packages/a/src/deep/thing.ts', 'export function thing() {}'),
      file('packages/a/src/plain.ts', 'export function plain() {}'),
      file('packages/a/src/dir/index.ts', 'export function fromDir() {}'),
      file('packages/a/src/subpath.ts', 'export function sub() {}'),
      file(
        'packages/a/src/consumer.ts',
        [
          "import { thing } from '@agentix-e/a';",
          "import { plain } from './plain.js';",
          "import { fromDir } from './dir';",
          "import { sub } from '@agentix-e/a/subpath';",
          'export const all = [thing, plain, fromDir, sub];',
        ].join('\n'),
      ),
      file(
        'tools/probe.mjs',
        "import { thing } from '../packages/a/dist/deep/thing.js';\nthing();",
      ),
    ];
  }

  function entries(files: readonly { readonly path: string; readonly text: string }[]) {
    const symbols = files
      .filter(
        (candidate) =>
          candidate.path.endsWith('thing.ts') ||
          candidate.path === 'packages/a/src/plain.ts' ||
          candidate.path === 'packages/a/src/dir/index.ts' ||
          candidate.path === 'packages/a/src/subpath.ts',
      )
      .flatMap((candidate) => extractExportedSymbols(candidate.text, candidate.path));
    return new Map(countCallers(symbols, files).map((entry) => [entry.symbol.name, entry]));
  }

  it('follows a relative specifier with an extension', () => {
    expect(entries(tree()).get('plain')?.productCallers).toEqual(['packages/a/src/consumer.ts']);
  });

  it('follows a relative specifier that names a directory', () => {
    expect(entries(tree()).get('fromDir')?.productCallers).toEqual(['packages/a/src/consumer.ts']);
  });

  it('follows a bare package specifier through the barrel, including `export * from`', () => {
    // The 118 cross-package uses `P1-census` requires to survive: the consumer
    // names the package, the barrel names the file, and the file declares the
    // symbol. Two hops, one caller.
    expect(entries(tree()).get('thing')?.productCallers).toEqual(['packages/a/src/consumer.ts']);
  });

  it('follows a subpath export, which the package `exports` map declares', () => {
    expect(entries(tree()).get('sub')?.productCallers).toEqual(['packages/a/src/consumer.ts']);
  });

  it("maps a tool's `dist` import back to the source that produced it", () => {
    // Without this, every symbol a tool imports reads as orphaned -- and the tools
    // are where the harness lives, so the loss would be entirely one-sided.
    expect(entries(tree()).get('thing')?.instrumentCallers).toEqual(['tools/probe.mjs']);
  });

  it('does not mistake a sibling module for the declaring one', () => {
    // `consumer.ts` imports `plain` from `./plain.js` and `sub` from a subpath;
    // neither name satisfies the other.
    const table = entries(tree());
    expect(table.get('plain')?.callerCount).toBe(1);
    expect(table.get('sub')?.callerCount).toBe(1);
  });

  it('terminates on a re-export cycle', () => {
    const cyclic = [
      file('packages/a/src/one.ts', "export * from './two.js';\nexport function one() {}"),
      file('packages/a/src/two.ts', "export * from './one.js';\nexport function two() {}"),
      file('packages/a/src/use.ts', "import { two } from '@agentix-e/a';\nexport const t = two;"),
      file('packages/a/src/index.ts', "export * from './one.js';"),
    ];
    const symbols = extractExportedSymbols(cyclic[1]?.text ?? '', 'packages/a/src/two.ts');
    const entry = countCallers(symbols, cyclic)[0];
    expect(entry?.productCallers).toEqual(['packages/a/src/use.ts']);
  });

  it('treats a bare specifier that is not a workspace package as no module', () => {
    const files = [
      file('packages/a/src/plain.ts', 'export function plain() {}'),
      // `node:fs` is a builtin, not a package: it must not resolve to anything, and
      // a file that only imports it cannot be a caller of anything here.
      file('packages/a/src/tool.ts', "import { readFileSync } from 'node:fs';\nplain;"),
    ];
    expect(entries(files).get('plain')?.callerCount).toBe(0);
  });

  it('falls back to the package entry when a subpath names no file', () => {
    // `@agentix-e/a/nope` is a typo or a removed export. The package entry is where
    // an unresolved subpath lands, which is also where the symbol actually is --
    // and guessing `[]` instead would report the caller as absent.
    const files = [
      file('packages/a/src/plain.ts', 'export function plain() {}'),
      file('packages/a/src/index.ts', "export * from './plain.js';"),
      file(
        'packages/a/src/typo.ts',
        "import { plain } from '@agentix-e/a/nope';\nexport const p = plain;",
      ),
    ];
    expect(entries(files).get('plain')?.productCallers).toEqual(['packages/a/src/typo.ts']);
  });

  it('resolves an import between two files at the repository root', () => {
    // `dirOf('loose.ts')` has no slash to split on. The branch exists because a
    // fixture at the root is legal input, and a resolver that assumed every path
    // has a directory would throw on it.
    const entry = countCallers(
      [{ name: 'loose', file: 'loose.ts', line: 1, kind: 'function' }],
      [
        file('loose.ts', 'export function loose() {}'),
        file('user.ts', "import { loose } from './loose.js';\nexport const u = loose;"),
      ],
    )[0];
    expect(entry?.productCallers).toEqual(['user.ts']);
  });

  it('ignores an empty import specifier', () => {
    // `import x from ''` is not valid TypeScript, and a parser that treated it as
    // a specifier would resolve it against the directory and match a barrel.
    const files = [
      file('packages/a/src/plain.ts', 'export function plain() {}'),
      file('packages/a/src/index.ts', "export * from './plain.js';"),
      file('packages/a/src/odd.ts', "import { plain } from '';\nexport const p = plain;"),
    ];
    expect(entries(files).get('plain')?.callerCount).toBe(0);
  });

  it('does not follow an import that resolves to no file', () => {
    const files = [
      file('packages/a/src/plain.ts', 'export function plain() {}'),
      file('packages/a/src/broken.ts', "import { plain } from './missing.js';\nplain;"),
    ];
    expect(entries(files).get('plain')?.callerCount).toBe(0);
  });

  it('does not read a specifier out of a comment', () => {
    const files = [
      file('packages/a/src/plain.ts', 'export function plain() {}'),
      file(
        'packages/a/src/doc.ts',
        "// import { plain } from './plain.js';\n/* import { plain } from './plain.js'; */\nplain;",
      ),
    ];
    expect(entries(files).get('plain')?.callerCount).toBe(0);
  });
});

describe('ambient module blocks', () => {
  it('closes the block on the line that balances the brace', () => {
    const source = [
      "declare module 'peer' {",
      '  export const a: number;',
      '}',
      'export function after() {}',
      "declare module 'other' {",
      '  export const b: number;',
      '}',
    ].join('\n');
    expect(extractExportedSymbols(source, 'packages/x/src/peer.d.ts').map((s) => s.name)).toEqual([
      'after',
    ]);
  });

  it('reads a block whose opening brace is on the next line', () => {
    const source = ["declare module 'peer'", '{', '  export const a: number;', '}'].join('\n');
    expect(extractExportedSymbols(source, 'packages/x/src/peer.d.ts')).toEqual([]);
  });

  it('does not treat a brace inside an ambient docblock as code', () => {
    const source = [
      '/**',
      " * A block that mentions { a brace } in prose, declaring module 'peer'.",
      ' */',
      'export function real() {}',
    ].join('\n');
    expect(extractExportedSymbols(source, 'packages/x/src/x.ts').map((s) => s.name)).toEqual([
      'real',
    ]);
  });
});

describe('whole-identifier matching', () => {
  it('does not let a longer name satisfy a shorter one', () => {
    // `norm` vs `normalize`: without identifier boundaries the census reports
    // almost nothing as orphaned on a codebase like this one.
    const pattern = identifierPattern('norm');
    expect(pattern.test('const n = norm(v);')).toBe(true);
    expect(pattern.test('const n = normalize(v);')).toBe(false);
    expect(pattern.test('const n = denorm(v);')).toBe(false);
  });

  it('treats $ as an identifier character, which \\b would not', () => {
    // JavaScript's \b considers `$` a non-word character, so `\bcost\b` matches
    // inside `$cost`. The explicit character classes get this right.
    const pattern = identifierPattern('cost');
    expect(pattern.test('total = cost;')).toBe(true);
    expect(pattern.test('total = $cost;')).toBe(false);
    expect(pattern.test('total = cost$;')).toBe(false);
    expect(pattern.test('total = cost_2;')).toBe(false);
  });

  it('escapes regex metacharacters in a symbol name', () => {
    // `$` is both an identifier character and a regex anchor; a name containing
    // it must match literally.
    const pattern = identifierPattern('$count');
    expect(pattern.test('let x = $count;')).toBe(true);
    expect(pattern.test('let x = a_count;')).toBe(false);
  });
});

describe('stripping comments before matching a name', () => {
  // The census decides "has a caller" by matching a symbol's name against file
  // text, so a name inside a comment used to count as a call. Measured on this
  // repository: `clampAwayFromZero` was reported as called by
  // `vitest.config.ts`, a file with no statement referencing it — the name
  // appeared only in the prose explaining why the function exists. That hides
  // dead code in the worst possible way, because the act of documenting a symbol
  // is what makes it disappear from the orphan report.

  it('blanks a line comment and everything after it', () => {
    const stripped = stripComments('const a = 1; // mentions target here\nconst b = 2;');
    expect(stripped).not.toContain('target');
    // The code before and after survives, and the newline still separates them.
    expect(stripped).toContain('const a = 1;');
    expect(stripped).toContain('const b = 2;');
    expect(stripped.split('\n')).toHaveLength(2);
  });

  it('blanks a block comment, including a multi-line one', () => {
    const stripped = stripComments('const a = 1;\n/* target\n   target */\nconst b = 2;');
    expect(stripped).not.toContain('target');
    expect(stripped).toContain('const a = 1;');
    expect(stripped).toContain('const b = 2;');
  });

  it('keeps every offset valid so a long comment cannot join two lines', () => {
    // Deleting a comment rather than blanking it would splice the code on either
    // side into one line, creating a match neither side has alone. Length is
    // preserved exactly, which rules that out.
    const source = 'const a = 1; /* long\ncomment\nspanning */ const b = 2;';
    const stripped = stripComments(source);
    expect(stripped).toHaveLength(source.length);
    // `1;` and `const` must not become adjacent.
    expect(stripped).not.toContain('1; const');
  });

  it('does not treat a comment marker inside a string literal as a comment', () => {
    // `'// not a comment'` is a string, and a naive scanner would cut the rest of
    // the file from it. The closing quote must survive for this to hold.
    const stripped = stripComments("const url = 'https://example.com/target';\nconst b = 1;");
    expect(stripped).toContain('target');
    expect(stripped).toContain('const b = 1;');
  });

  it('does not let an apostrophe in a comment open a string', () => {
    // The failure this guards: a scanner that skips strings without regard for
    // comments reads `// don't` as an unterminated string and blanks the rest of
    // the file, which would make every symbol look unreferenced.
    const stripped = stripComments("// don't reference target\nconst b = 'kept';");
    expect(stripped).not.toContain('target');
    expect(stripped).toContain('kept');
  });

  it('does not let an apostrophe inside a regular expression open a string', () => {
    // The failure this guards is the one that actually happened. `stripComments` had no
    // regex-literal case, so the apostrophe in `/^[A-Za-z][A-Za-z'\u2019-]{0,23}$/` opened a string
    // and every comment after it was copied through as code. `assertRuleTable`, mentioned in one doc
    // comment, silently acquired a caller and left the orphan ledger -- a denominator shrinking with
    // no edit behind it.
    const source = [
      "const pattern = /^[A-Za-z][A-Za-z'\u2019-]{0,23}$/;",
      '// target is only mentioned here',
      'const b = 1;',
    ].join('\n');
    const stripped = stripComments(source);
    expect(stripped).not.toContain('target');
    expect(stripped).toContain('const pattern');
  });

  it('treats a slash after an operand as division, so a comment after it still blanks', () => {
    const stripped = stripComments('const half = total / 2; // target\nconst b = 1;');
    expect(stripped).not.toContain('target');
    expect(stripped).toContain('total / 2');
  });

  it('recognises a regex after a keyword, and does not swallow the line after it', () => {
    const stripped = stripComments("function f(x) { return /a'b/.test(x); }\n// target\n");
    expect(stripped).not.toContain('target');
    expect(stripped).toContain("return /a'b/");
  });

  it('lets a misdetected regex cost one line rather than the rest of the file', () => {
    // The newline guard, asserted: whatever the heuristic gets wrong, the damage stops at the line
    // break. A scanner that ate the file would report every later symbol as unused.
    const stripped = stripComments('const a = 1 / 2\n// target\nconst b = 3;');
    expect(stripped).not.toContain('target');
  });

  it('keeps a template literal, which is where dynamic references live', () => {
    const stripped = stripComments('const p = `./target.js`;');
    expect(stripped).toContain('target');
  });

  it('is a fixed point when there are no comments', () => {
    const source = 'export function f(a: number): number {\n  return a + 1;\n}';
    expect(stripComments(source)).toBe(source);
  });

  it('keeps the line grid of a file with a multi-line block comment', () => {
    // THE REGRESSION TEST for the renumbering defect. Every symbol carries a
    // 1-based line, and `isReferencedLocally` reads that line back out of this
    // function's output. Blanking the newlines inside a block comment therefore
    // renumbered every file that has one: measured on `export-census.ts` itself,
    // 909 lines were reported as 511, and a symbol declared at line 663 could not
    // be found — the out-of-range guard answered "no local reference", so live,
    // locally-called code was reported as referenced nowhere. 91 of 396 entries
    // were classified differently once the grid was restored, 62 of them from
    // "nothing mentions it" to "the file calls it".
    const source = ['/* one', '   two', '   three */', 'const after = 1;'].join('\n');
    const stripped = stripComments(source);
    expect(stripped.split('\n')).toHaveLength(source.split('\n').length);
    expect(stripped).toHaveLength(source.length);
    expect(stripped.split('\n')[3]).toBe('const after = 1;');
  });

  it('classifies a declaration that follows a multi-line comment, by its own line', () => {
    // The same defect end to end. The comment is long enough that the blanked
    // line grid used to end before the declaration's line number.
    const source = [
      '/* one',
      '   two',
      '   three */',
      'export function fuseRerank() {}',
      'const x = fuseRerank();',
    ].join('\n');
    const entry = entryFor(
      { name: 'fuseRerank', file: 'packages/a/src/x.ts', line: 4, kind: 'function' },
      [file('packages/a/src/x.ts', source)],
    );
    expect(entry.referencedLocally).toBe(true);
  });

  it('does not lengthen the output when a block comment never closes', () => {
    // The closing delimiter was pushed unconditionally, so a file truncated
    // inside a comment grew by two characters and every offset after the cut
    // shifted — the one property this function exists to keep.
    const truncated = 'const a = 1;\n/* unterminated';
    const stripped = stripComments(truncated);
    expect(stripped).toHaveLength(truncated.length);
  });

  it('survives a string whose escape runs off the end of the file', () => {
    // The `?? ''` on the escape's second character. It is reachable: a file
    // truncated mid-string ends with a lone backslash, and reading one past the
    // end yields `undefined`. Without the fallback the push would emit the string
    // "undefined" into the output and lengthen it, silently shifting every offset
    // after the truncation point -- which is the one thing this function exists to
    // keep stable.
    //
    // The input is a truncated literal rather than a complete one because a
    // complete `'a\\'` consumes two characters and never reaches the boundary.
    const truncated = "const s = 'unterminated\\";
    const stripped = stripComments(truncated);
    expect(stripped).toHaveLength(truncated.length);
    expect(stripped).not.toContain('undefined');
  });

  it('classifies a name mentioned only in a comment as having no caller', () => {
    // The end-to-end form of the defect, at the unit level.
    const symbol: ExportedSymbol = {
      name: 'extractedHelper',
      file: 'packages/core/src/a.ts',
      line: 1,
      kind: 'function',
    };
    const entry = entryFor(symbol, [
      file('packages/core/src/a.ts', 'export function extractedHelper() {}'),
      file('packages/core/src/other.ts', '// extractedHelper is documented elsewhere\n'),
    ]);
    expect(entry.callerCount).toBe(0);
    expect(entry.callers).toEqual([]);
  });

  it('still classifies a real call as a caller', () => {
    // POSITIVE CONTROL for the assertion above. A matcher that stripped too much
    // — or stripped the whole file — would report zero callers for everything and
    // pass the previous test while making the census useless.
    const symbol: ExportedSymbol = {
      name: 'extractedHelper',
      file: 'packages/core/src/a.ts',
      line: 1,
      kind: 'function',
    };
    const entry = entryFor(symbol, [
      file('packages/core/src/a.ts', 'export function extractedHelper() {}'),
      callSite(
        'packages/core/src/other.ts',
        'const x = extractedHelper();\n',
        'packages/core/src/a.ts',
        'extractedHelper',
      ),
    ]);
    expect(entry.callerCount).toBe(1);
    expect(entry.callers).toEqual(['packages/core/src/other.ts']);
  });

  it('counts a real call even when the file also mentions the name in a comment', () => {
    // The two must not cancel: a comment does not remove a genuine call, and a
    // call does not license the comment. Both directions are asserted here rather
    // than only in isolation, so a regression in either is caught.
    const symbol: ExportedSymbol = {
      name: 'extractedHelper',
      file: 'packages/core/src/a.ts',
      line: 1,
      kind: 'function',
    };
    const entry = entryFor(symbol, [
      file('packages/core/src/a.ts', 'export function extractedHelper() {}'),
      callSite(
        'packages/core/src/other.ts',
        '// see extractedHelper\nconst y = extractedHelper();\n',
        'packages/core/src/a.ts',
        'extractedHelper',
      ),
    ]);
    expect(entry.callerCount).toBe(1);
  });

  it('ignores a name in the declaring file\u2019s own doc comment for local use', () => {
    // `referencedLocally` asks whether the symbol is used as code inside its own
    // file. A doc comment that restates the name is not a use — otherwise
    // extracting a guarded body into a helper and documenting it would mark the
    // helper as locally referenced even when nothing called it.
    const symbol: ExportedSymbol = {
      name: 'clampAwayFromZero',
      file: 'packages/core/src/math.ts',
      line: 1,
      kind: 'function',
    };
    const undocumentedUse = entryFor(symbol, [
      file('packages/core/src/math.ts', 'export function clampAwayFromZero(v: number) {}\n'),
    ]);
    expect(undocumentedUse.referencedLocally).toBe(false);

    const docOnly = entryFor(symbol, [
      file(
        'packages/core/src/math.ts',
        '/* The clampAwayFromZero guard keeps d from underflowing. */\nexport function clampAwayFromZero(v: number) {}\n',
      ),
    ]);
    expect(docOnly.referencedLocally).toBe(false);

    const real = entryFor(symbol, [
      file(
        'packages/core/src/math.ts',
        'export function clampAwayFromZero(v: number) { return v; }\nconst x = clampAwayFromZero(1);\n',
      ),
    ]);
    expect(real.referencedLocally).toBe(true);
  });
});

describe('blanking string bodies before matching a name', () => {
  it('blanks a quoted body, keeps both delimiters and the length', () => {
    // Length and delimiters are the contract: the result is read line by line by
    // `isReferencedLocally`, and a caller that reports a match must still be able
    // to locate it in the original text at the same offset.
    const source = "const a = 'needle';\n";
    const stripped = stripStringContent(source);
    expect(stripped).toHaveLength(source.length);
    expect(stripped).not.toContain('needle');
    expect(stripped.match(/'/g)).toHaveLength(2);
  });

  it('blanks a double-quoted body as well', () => {
    expect(stripStringContent('const a = "needle";')).not.toContain('needle');
  });

  it('keeps a template substitution, which is a call and not text', () => {
    // The whole reason bodies and substitutions are handled separately. `hashText`
    // is called six times in exactly this shape in cortex-eval; blanking it would
    // report a live, heavily-used helper as dead code.
    const stripped = stripStringContent('const k = `t-${hashText(turn)}`;');
    expect(stripped).toContain('hashText');
    expect(stripped).not.toContain('t-');
  });

  it('keeps a nested template inside a substitution', () => {
    const stripped = stripStringContent('const k = `${wrap(`inner ${deep(x)}`)}`;');
    expect(stripped).toContain('deep');
    expect(stripped).toContain('wrap');
    expect(stripped).not.toContain('inner');
  });

  it('keeps code after a substitution closes, including a second one', () => {
    // The brace counter. Without it the first `}` ends the literal and the rest of
    // the file reads as string body — which hides every later reference.
    const stripped = stripStringContent('const k = `${a} text ${b}`;\nconst after = tail();');
    expect(stripped).toContain('a');
    expect(stripped).toContain('b');
    expect(stripped).toContain('tail');
    expect(stripped).not.toContain('text');
  });

  it('does not let a quote inside a regex open a string', () => {
    // `/[A-Za-z']/` is a real regex in this repository. A scanner that read the
    // apostrophe as an opening quote would blank the remainder of the file and
    // report every later symbol as uncalled.
    const source = "const re = /[A-Za-z']/;\nconst later = needle();";
    const stripped = stripStringContent(source);
    expect(stripped).toContain('needle');
    expect(stripped).toContain('[A-Za-z');
  });

  it('does not close a literal on an escaped delimiter', () => {
    const source = "const a = 'it\\'s needle';\nconst later = after();";
    const stripped = stripStringContent(source);
    expect(stripped).not.toContain('needle');
    expect(stripped).toContain('after');
  });

  it('preserves newlines, so line-oriented readers keep their coordinates', () => {
    const source = "const a = 'one\ntwo';\nconst b = 2;";
    const stripped = stripStringContent(source);
    expect(stripped.split('\n')).toHaveLength(source.split('\n').length);
    expect(stripped.split('\n')[2]).toBe('const b = 2;');
  });

  it('survives an escape that runs off the end of the file', () => {
    const truncated = "const s = 'unterminated\\";
    const stripped = stripStringContent(truncated);
    expect(stripped).toHaveLength(truncated.length);
    expect(stripped).not.toContain('undefined');
  });

  it('counts in UTF-16 units, so an astral character does not shift the rest', () => {
    // `[...text]` iterates code points: an emoji outside the BMP is one slot there
    // and two UTF-16 units in the file, so every index after it addresses the wrong
    // character and the blanking lands one place off, eating the closing quote and
    // reaching into the code that follows.
    const source = 'const g = "x🎯 needle";\nconst after = tail();';
    const stripped = stripStringContent(source);
    expect(stripped).toHaveLength(source.length);
    expect(stripped.endsWith(';\nconst after = tail();')).toBe(true);
    expect(stripped).not.toContain('needle');
  });

  it('is a fixed point on code with no literals', () => {
    const source = 'export function f(a: number): number {\n  return a + 1;\n}';
    expect(stripStringContent(source)).toBe(source);
  });
});

describe('assembling the report', () => {
  it('groups symbols by their declaring package', () => {
    const files = [
      file('packages/core/src/a.ts', 'export function one() {}'),
      file('packages/eval/src/b.ts', 'export function two() {}'),
    ];
    const core = censusPackage('core', files);
    const evalPkg = censusPackage('eval', files);
    expect(core.entries.map((e) => e.symbol.name)).toEqual(['one']);
    expect(evalPkg.entries.map((e) => e.symbol.name)).toEqual(['two']);
  });

  it('counts totals and orphans across packages', () => {
    const report = buildCensusReport([
      {
        packageName: 'a',
        entries: [
          {
            symbol: { name: 'x', file: 'packages/a/src/x.ts', line: 1, kind: 'function' },
            callerCount: 0,
            callers: [],
          },
          {
            symbol: { name: 'y', file: 'packages/a/src/x.ts', line: 2, kind: 'function' },
            callerCount: 2,
            callers: ['p', 'q'],
          },
        ],
      },
      {
        packageName: 'b',
        entries: [
          {
            symbol: { name: 'z', file: 'packages/b/src/z.ts', line: 1, kind: 'function' },
            callerCount: 0,
            callers: [],
          },
        ],
      },
    ]);
    expect(report.totalSymbols).toBe(3);
    expect(report.orphanCount).toBe(2);
  });

  it('lists orphans as package-qualified locations, sorted', () => {
    const report = buildCensusReport([
      {
        packageName: 'zeta',
        entries: [
          {
            symbol: { name: 'b', file: 'packages/zeta/src/x.ts', line: 9, kind: 'function' },
            callerCount: 0,
            callers: [],
          },
        ],
      },
      {
        packageName: 'alpha',
        entries: [
          {
            symbol: { name: 'a', file: 'packages/alpha/src/x.ts', line: 4, kind: 'class' },
            callerCount: 0,
            callers: [],
          },
          {
            symbol: { name: 'called', file: 'packages/alpha/src/x.ts', line: 5, kind: 'class' },
            callerCount: 1,
            callers: ['one'],
          },
        ],
      },
    ]);
    expect(listOrphans(report)).toEqual([
      'alpha: a (packages/alpha/src/x.ts:4)',
      'zeta: b (packages/zeta/src/x.ts:9)',
    ]);
  });

  it('returns nothing from a report with no orphans', () => {
    const report = buildCensusReport([
      {
        packageName: 'a',
        entries: [
          {
            symbol: { name: 'x', file: 'packages/a/src/x.ts', line: 1, kind: 'function' },
            callerCount: 1,
            callers: ['one'],
          },
        ],
      },
    ]);
    expect(listOrphans(report)).toEqual([]);
    expect(report.orphanCount).toBe(0);
  });
});

describe('separating a local reference from no reference at all', () => {
  it('marks an orphan that is called from another function in its own file', () => {
    // `logBeta` calls `logGamma`; the census saw no caller, but the symbol is
    // very much alive. This is the 200-entry majority of the 235 orphans.
    const entry = entryFor(
      {
        name: 'logGamma',
        file: 'packages/cortex-core/src/math/stats.ts',
        line: 1,
        kind: 'function',
      },
      [
        file(
          'packages/cortex-core/src/math/stats.ts',
          [
            'export function logGamma(z: number): number {',
            '  return finitePart(z);',
            '}',
            'export function logBeta(a: number, b: number): number {',
            '  return logGamma(a) + logGamma(b) - logGamma(a + b);',
            '}',
          ].join('\n'),
        ),
      ],
    );
    expect(entry.callerCount).toBe(0);
    expect(entry.referencedLocally).toBe(true);
  });

  it('does NOT treat a symbol declaration as a reference to itself', () => {
    const entry = entryFor(
      {
        name: 'logGamma',
        file: 'packages/cortex-core/src/math/stats.ts',
        line: 1,
        kind: 'function',
      },
      [
        file(
          'packages/cortex-core/src/math/stats.ts',
          ['export function logGamma(z: number): number {', '  return z;', '}'].join('\n'),
        ),
      ],
    );
    expect(entry.referencedLocally).toBe(false);
  });

  it('does NOT treat self-recursion as a local reference', () => {
    // The sentinel for the declaring-file rule: a recursive function calls
    // itself, and a call to itself is not evidence that anything else wants it.
    // Without the enclosing-body exclusion this reads as `true`.
    const entry = entryFor(SUBJECT, [
      file(SUBJECT.file, 'export function fuseRerank() { return fuseRerank(); }'),
    ]);
    expect(entry.callerCount).toBe(0);
    expect(entry.referencedLocally).toBe(false);
  });

  it('does NOT treat a mention inside a string in its own body as a local reference', () => {
    // `resolveContradiction` throws `'resolveContradiction: empty facts'`. That
    // is the symbol's own body naming itself, not a caller asking for it.
    const entry = entryFor(
      {
        name: 'resolveContradiction',
        file: 'packages/cortex-core/src/contradiction/resolve.ts',
        line: 1,
        kind: 'function',
      },
      [
        file(
          'packages/cortex-core/src/contradiction/resolve.ts',
          [
            'export function resolveContradiction(facts: readonly Fact[]): Resolution {',
            "  if (facts.length === 0) throw new Error('resolveContradiction: empty facts');",
            '  return pick(facts);',
            '}',
          ].join('\n'),
        ),
      ],
    );
    expect(entry.referencedLocally).toBe(false);
  });

  it('does not treat a comment naming the symbol as a reference in its own file', () => {
    // This test used to assert `true` and carry the justification for not
    // stripping comments: doing so "would reclassify live symbols like `hashText`
    // (called six times inside a template literal) as dead".
    //
    // That justification was wrong on its own terms, which is why it is worth
    // recording rather than quietly flipping the assertion. `hashText` is called
    // from *template literals*, not from comments — `\`t-${hashText(turn)}\`` — and
    // `stripComments` copies string and template literals through verbatim. The
    // feared regression never existed, so the conclusion drawn from it ("leave
    // comments counted as references") was unsound. `hashText` is still
    // `referencedLocally: true` today, for the right reason.
    //
    // `retrieveTopK` is the case that exposes the real cost. Its in-file mentions
    // are a declaration at line 429 and four comments (lines 101, 866, 881, 939),
    // so counting comments made it look locally used when nothing in the file
    // calls it. The old test cited `retrieveTopK` as the acceptable price of the
    // trade-off; it was in fact the false positive that the trade-off produced.
    const entry = entryFor(
      {
        name: 'retrieveTopK',
        file: 'packages/cortex-eval/src/retrieval.ts',
        // 1, not the real file's 429: the coordinate is into the fixture below.
        line: 1,
        kind: 'function',
      },
      [
        file(
          'packages/cortex-eval/src/retrieval.ts',
          [
            'export async function retrieveTopK(ctx: Context): Promise<Hit[]> {',
            '  return ctx.hits;',
            '}',
            '// The cap keeps the injected context at the same size as a single-query `retrieveTopK`.',
          ].join('\n'),
        ),
      ],
    );
    expect(entry.referencedLocally).toBe(false);
  });

  it('still counts a template-literal call as a local reference', () => {
    // POSITIVE CONTROL for the case above, and the direct refutation of the old
    // trade-off's premise. `hashText` is only ever called inside template
    // literals, so if stripping broke these it would be reported as dead.
    //
    // The declaration is spread over several lines, as the real `hashText` is.
    // A one-line body would put the calls inside `declarationSpanEnd`'s range and
    // `isReferencedLocally` excludes a declaration's own body deliberately, so a
    // single-line fixture would silently test the body-exclusion rule instead of
    // the template-literal rule. `line` is the fixture's own 1-based coordinate,
    // not the real file's: an out-of-range line makes the function return false
    // without reading anything, which is a green-looking way to test nothing.
    const entry = entryFor(
      {
        name: 'hashText',
        file: 'packages/cortex-eval/src/retrieval.ts',
        line: 1,
        kind: 'function',
      },
      [
        file(
          'packages/cortex-eval/src/retrieval.ts',
          [
            'export function hashText(text: string): string {',
            '  return text;',
            '}',
            'const id = `t-${hashText(turn)}`;',
            'const other = `s-${hashText(session.join("\\n"))}`;',
          ].join('\n'),
        ),
      ],
    );
    expect(entry.referencedLocally).toBe(true);
  });

  it('finds a reference that appears before the declaration', () => {
    // A `const` arrow used by a function declared above it must count; scanning
    // only forward from the declaration line would miss it.
    const entry = entryFor(
      { name: 'floorAt', file: 'packages/cortex-core/src/x.ts', line: 4, kind: 'const' },
      [
        file(
          'packages/cortex-core/src/x.ts',
          [
            'function clampAll(v: number[]): number[] {',
            '  return v.map((n) => floorAt(n));',
            '}',
            'export const floorAt = (n: number): number => n;',
          ].join('\n'),
        ),
      ],
    );
    expect(entry.referencedLocally).toBe(true);
  });

  it('finds a reference on the declaration line when the body is not on it', () => {
    // `export const defaultLimit = baseLimit + 1;` names `baseLimit` on the
    // declaration line of a *different* symbol in the same file.
    const entry = entryFor(
      { name: 'baseLimit', file: 'packages/cortex-core/src/x.ts', line: 1, kind: 'const' },
      [
        file(
          'packages/cortex-core/src/x.ts',
          ['export const baseLimit = 10;', 'export const defaultLimit = baseLimit + 1;'].join('\n'),
        ),
      ],
    );
    expect(entry.referencedLocally).toBe(true);
  });

  it('reads a multi-line signature without mistaking it for the body', () => {
    // The opening brace is on a later line than the declaration. A single-line
    // check would treat the entire file as "inside the body" and find nothing.
    const entry = entryFor(
      { name: 'sinkhorn', file: 'packages/cortex-core/src/math/ot.ts', line: 1, kind: 'function' },
      [
        file(
          'packages/cortex-core/src/math/ot.ts',
          [
            'export function sinkhorn(',
            '  a: number[],',
            '): SinkhornResult {',
            '  return run(a);',
            '}',
            'export const transportCost = (a: number[]) => sinkhorn(a).cost;',
          ].join('\n'),
        ),
      ],
    );
    expect(entry.referencedLocally).toBe(true);
  });

  it('does not count a docstring mention as a caller', () => {
    // THE REGRESSION TEST for a defect that was found, mis-diagnosed as
    // unavoidable, and worked around for a while.
    //
    // The first version of this test asserted the OPPOSITE — that a docstring
    // mention *does* count as a caller — and was titled "which is why prose must
    // not name orphans". The story behind it: the docstring of
    // `isReferencedLocally` named four real orphans as examples, the census
    // matched whole-file text, and all four gained `caller: export-census.ts`
    // and silently left the orphan list while `--check` reported no new orphans.
    //
    // The conclusion drawn then was that the behaviour was inherent and the rule
    // had to be "never write a symbol name in prose". That was wrong. The
    // behaviour was a bug in the matcher, not a property of the problem, and the
    // cost of the workaround was that the tool silently hid dead code whenever
    // somebody documented it.
    //
    // `stripComments` fixes the cause, so the rule is withdrawn: prose may name a
    // symbol freely, and this asserts that naming one does NOT retire a finding.
    const entry = entryFor(
      { name: 'orphanedHelper', file: 'packages/a/src/x.ts', line: 1, kind: 'function' },
      [
        file('packages/a/src/x.ts', 'export function orphanedHelper() {}'),
        file('packages/b/src/doc.ts', '// see orphanedHelper for the example'),
      ],
    );
    expect(entry.callerCount).toBe(0);
    expect(entry.callers).toEqual([]);
  });

  it('does not count a mention inside a block comment as a caller', () => {
    // The multi-line form, which is where real documentation actually lives. The
    // workaround this replaces was hardest to honour here: a JSDoc block on a
    // neighbouring function is the natural place to cross-reference a sibling.
    const entry = entryFor(
      { name: 'orphanedHelper', file: 'packages/a/src/x.ts', line: 1, kind: 'function' },
      [
        file('packages/a/src/x.ts', 'export function orphanedHelper() {}'),
        file(
          'packages/b/src/doc.ts',
          [
            '/**',
            ' * Does the thing.',
            ' *',
            ' * Compare orphanedHelper, which does the other thing.',
            ' */',
            'export function unrelated() {}',
          ].join('\n'),
        ),
      ],
    );
    expect(entry.callerCount).toBe(0);
  });

  it('keeps the local-reference flag off symbols that already have a caller', () => {
    // The flag only exists to explain an orphan. Setting it on called symbols
    // would make it a second, redundant spelling of `callerCount > 0`.
    const entry = entryFor(SUBJECT, [
      file(SUBJECT.file, 'export function fuseRerank() { return fuseRerank(); }'),
      callSite('packages/cortex-eval/src/use.ts', 'fuseRerank();'),
    ]);
    expect(entry.callerCount).toBe(1);
    expect(entry.referencedLocally).toBeUndefined();
  });

  it('treats an unbalanced declaration as spanning to the end of the file', () => {
    // A truncated or malformed file never closes its brace. Being generous with
    // the span is the safe direction: it can only push a mention into the body,
    // which under-reports local use, and the alternative — stopping at the
    // declaration line — would claim the whole rest of the file is outside it.
    const entry = entryFor(
      { name: 'halfWritten', file: 'packages/a/src/x.ts', line: 1, kind: 'function' },
      [
        file(
          'packages/a/src/x.ts',
          ['export function halfWritten() {', '  return halfWritten();'].join('\n'),
        ),
      ],
    );
    expect(entry.callerCount).toBe(0);
    // The only mention is inside the unterminated body, so it is self-reference.
    expect(entry.referencedLocally).toBe(false);
  });

  it('leaves the flag unset when the declaring file was not supplied', () => {
    // A hand-built call passes only the files it knows about. Nothing can be
    // said about local use, and inventing `false` would report the symbol as
    // dead; the report's own reading of an absent flag is what handles it.
    const entry = entryFor(
      { name: 'elsewhere', file: 'packages/a/src/absent.ts', line: 1, kind: 'function' },
      [file('packages/b/src/other.ts', 'const x = 1;')],
    );
    expect(entry.callerCount).toBe(0);
    expect(entry.referencedLocally).toBeUndefined();
  });
});

describe('classifying the orphan debt', () => {
  /** A report with one orphan of each class, hand-built to keep the equation exact. */
  function mixedReport() {
    return buildCensusReport([
      {
        packageName: 'a',
        entries: [
          {
            symbol: { name: 'live', file: 'packages/a/src/x.ts', line: 1, kind: 'function' },
            callerCount: 0,
            callers: [],
            referencedLocally: true,
          },
          {
            symbol: { name: 'dead', file: 'packages/a/src/x.ts', line: 2, kind: 'function' },
            callerCount: 0,
            callers: [],
            referencedLocally: false,
          },
          {
            symbol: { name: 'called', file: 'packages/a/src/x.ts', line: 3, kind: 'function' },
            callerCount: 3,
            callers: ['p', 'q', 'r'],
          },
        ],
      },
    ]);
  }

  it('counts the two orphan classes and keeps their sum equal to the orphan count', () => {
    const report = mixedReport();
    expect(report.orphanCount).toBe(2);
    expect(report.referencedLocallyCount).toBe(1);
    expect(report.unreferencedCount).toBe(1);
    expect(report.referencedLocallyCount + report.unreferencedCount).toBe(report.orphanCount);
  });

  it('counts an orphan with no classification recorded as unreferenced', () => {
    // Entries assembled by hand (or by an older reader) carry no flag. Reading
    // an absent flag as "referenced" would hide debt; reading it as
    // "unreferenced" over-reports it, which is the direction that gets checked.
    const report = buildCensusReport([
      {
        packageName: 'a',
        entries: [
          {
            symbol: { name: 'unknown', file: 'packages/a/src/x.ts', line: 1, kind: 'function' },
            callerCount: 0,
            callers: [],
          },
        ],
      },
    ]);
    expect(report.unreferencedCount).toBe(1);
    expect(report.referencedLocallyCount).toBe(0);
  });

  it('lists the locally-referenced orphans as package-qualified locations, sorted', () => {
    expect(listReferencedLocally(mixedReport())).toEqual(['a: live (packages/a/src/x.ts:1)']);
  });

  it('lists the unreferenced orphans as package-qualified locations, sorted', () => {
    expect(listUnreferenced(mixedReport())).toEqual(['a: dead (packages/a/src/x.ts:2)']);
  });

  it('partitions the orphans, so no orphan is listed twice or dropped', () => {
    const report = mixedReport();
    const both = [...listReferencedLocally(report), ...listUnreferenced(report)].sort();
    expect(both).toEqual(listOrphans(report));
  });

  it('returns nothing from the classifier lists when there is no orphan debt', () => {
    const report = buildCensusReport([
      {
        packageName: 'a',
        entries: [
          {
            symbol: { name: 'called', file: 'packages/a/src/x.ts', line: 1, kind: 'function' },
            callerCount: 1,
            callers: ['one'],
          },
        ],
      },
    ]);
    expect(listReferencedLocally(report)).toEqual([]);
    expect(listUnreferenced(report)).toEqual([]);
  });
});
