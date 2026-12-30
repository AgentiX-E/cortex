/**
 * Every coverage-ignore annotation is enumerated, justified, and pinned.
 *
 * ## Why this test exists
 *
 * `c8 ignore` / `v8 ignore` comments assert that a line of code cannot execute.
 * That assertion is invisible to the type system, invisible to a code reviewer
 * skimming a diff, and — as `docs/FIX-COVERAGE-GATE-NOISE.md` establishes —
 * unreliable in a second way too: the annotations under-suppress on some runs,
 * so the reported percentage moves between identical invocations of the suite.
 *
 * So an annotation is a load-bearing claim about the code, and an *undeclared*
 * annotation is a claim nobody reviewed. This test makes the set explicit: the
 * count is pinned, every entry carries its reason, and adding a new one fails
 * until it is declared here.
 *
 * ## The stated reasons in the statistics module were FALSE when written
 *
 * That module lived in this package until `#25` and now lives in
 * `cortex-eval/src/stats.ts`, because the product called one of its functions and the
 * harness called the other eleven. The history below stays where it happened rather than
 * moving with the file: what it teaches is about annotations, and an annotation does not
 * become a different lesson by changing packages. The code it drove is out of this
 * package's coverage set now, so nothing here depends on it -- `math/kahan.ts` is what
 * remains, and it carries no annotation.
 *
 * An earlier version of this comment claimed the annotations were verified
 * correct by a 29.9-order-of-magnitude margin. **That verification was wrong**,
 * and so was the method behind it: replicating the continued fraction over a grid
 * of `(x, df)` pairs and taking the minimum `|c|`/`|d|` asks whether the guard is
 * reachable *by that grid*, while the annotation claims something about *all
 * valid inputs*.
 *
 * `Infinity` is a valid input, and the suite already passes it. Replacing each of
 * the five in-loop guard bodies with a throwing sentinel failed **six tests per
 * guard**, and `studentTCdf(±Infinity, 10)` tripped all five on its own.
 *
 * ## ...and are only now correct, by accident
 *
 * Chasing that contradiction uncovered **two genuine defects**, and fixing them
 * moved the guards into the unreachable state the annotations had assumed:
 *
 * 1. `logGamma`'s reflection branch used `sin(pi z)` where the identity requires
 *    `|sin(pi z)|`, so it took `Math.log` of a negative number and returned NaN
 *    for every negative non-integer input.
 * 2. `regularizedIncompleteBeta` omitted the complementary-identity branch, so it
 *    ran the continued fraction far outside its convergence region and returned
 *    values wrong by orders of magnitude for small `p` -- without producing NaN.
 *
 * With both fixed, re-running the same sentinel experiment leaves the suite
 * **green**: all five guards are genuinely unreachable. The annotation text was
 * false when written and true now, for a reason it never stated. That is the
 * useful lesson -- **an annotation is a claim about a specific version of the
 * code, and a later bug fix can silently make it true or false.**
 *
 * ## A correct annotation is still not the fix
 *
 * The paragraph above used to end the story, and ending it there was the mistake.
 * "Genuinely unreachable" and "correctly annotated" together still leave six arms
 * counted against the denominator, because `@vitest/coverage-v8` honours neither
 * `c8 ignore` nor `v8 ignore`: swapping the spelling produced **byte-identical**
 * output, with the file pinned at 93.29% and the same uncovered lines listed. An
 * annotation that the provider ignores is not a suppression, it is a comment, and
 * a comment does not make a file pass a 95% floor.
 *
 * The guards were therefore **extracted rather than suppressed**. The five
 * identical clamps became `clampAwayFromZero`, the df decision became
 * `degenerateDfPValue`, and both are driven directly by
 * `stats-degenerate.test.ts`. This is the difference that matters: a guard buried
 * inside a private loop cannot be reached by any test, whereas an exported
 * function can, so the coverage is **earned** instead of excluded. `stats.ts` now
 * reports 100% on all four dimensions with zero annotations.
 *
 * Reachability was re-measured rather than inferred. A counter injected into each
 * guard body stayed empty across the whole suite, while an always-executed
 * positive control on the same channel read 5 -- so the empty readings mean "not
 * hit", not "channel broken". One of the six turned out to be **reachable**, and
 * the algebra that said otherwise was wrong: `welchTTest([0, v, 2v], [v, v, v])`
 * with `v = 10^-100` drives the variance to underflow to zero, and the `dfDenom`
 * guard fires six times on the previously-uncovered `ma === mb` arm. A test now
 * covers it. Reachability at these edges is decided by floating-point underflow,
 * which is not something a proof on paper can rule out.
 *
 * See `docs/FIX-COVERAGE-GATE-NOISE.md` §5, §7 and §10.
 *
 * ## The gate was scoped to one package and blind to one provider — both fixed
 *
 * This test used to scan `cortex-core/src` only, and its pattern recognised the
 * `c8` and `v8` prefixes but not `istanbul`. Two consequences, both measured
 * rather than argued, and both now closed:
 *
 * 1. **Scope.** The two `c8 ignore start` shims that used to live in `cortex-ai`
 *    (the optional peer loaders) were outside the scanned directory, so the
 *    file's central claim -- "the set is enumerated" -- was true of one package
 *    and false of the repository. Both shims have since been removed outright:
 *    the loaders take the module as a parameter now, so there is nothing to
 *    exclude and this test's scope covers a package with no annotations at all.
 * 2. **Prefix.** Six files carried `/* istanbul ignore file ... *\/` and the
 *    pattern could not see any of them. Worse, `istanbul ignore file` is **not a
 *    suppression that vitest's v8 provider honours**: deleting all five in
 *    `cortex-core` left the reported figure bit-identical (raw counters
 *    946/958 = 98.7474%, both before and after). The annotations were therefore
 *    not hiding untested code -- they were hiding *nothing*, while reading as
 *    though a decision had been made and reviewed. That is the same shape as a
 *    feature flag that is set and never consumed: `docs/AUDIT-B7-DEAD-SWITCH.md`.
 *
 * The fix was to delete them, not to enumerate them. A pin on a no-op annotation
 * would have preserved the appearance of review over an empty set of
 * consequences, and the type-only files needed no exemption at all: they compile
 * to zero statements, so `coverage-final.json` records `statementMap: {}` and the
 * text report omits them. `hasNoRuntimeCode` below asserts that property
 * directly, so the reason those files are absent from the report is checked
 * rather than assumed.
 *
 * ## What this test does NOT do
 *
 * It does not verify that each annotation's stated reason is true, and the
 * statistics case above shows why that matters: the reasons are prose, and
 * prose cannot be checked by pattern-matching the file. Reachability has to be
 * *measured* — by perturbing the code and observing behaviour from outside it,
 * which is what the throwing-sentinel method does and what the counter-based
 * probe did not (a counter added to a body changes v8's block structure and is
 * credited to a different line). What this test guarantees is narrower and still
 * worth having: **the set cannot grow silently**, so a new suppression
 * necessarily reaches a reviewer.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';

/**
 * True when a top-level statement emits no JavaScript.
 *
 * Used by the type-only-file test below. `export type X = ...`, `export interface
 * X {}` and `import type` all disappear at compile time; a wrapped declaration is
 * unwrapped rather than special-cased, so a future `export declare const` (which
 * also emits nothing) is classified correctly instead of being reported as
 * runtime code.
 */
function isTypeLevelExport(node: ts.Statement): boolean {
  if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) {
    return true;
  }
  if (ts.isImportDeclaration(node)) {
    // `import type { X } from '...'` is erased; a value import is not, and it
    // does emit an import statement even if nothing is used at runtime.
    return node.importClause?.isTypeOnly === true;
  }
  if (ts.isExportDeclaration(node)) {
    // `export { type X }` / `export type { X }` are erased; a plain re-export of
    // values is not.
    return node.isTypeOnly;
  }
  if (ts.isVariableStatement(node)) {
    // `declare const X: T` is erased; `const X = 1` is not. TypeScript's flag for
    // this is `NodeFlags.Ambient`, but it is marked internal in the published
    // typings, so testing the modifier through the modifier list is what
    // type-checks. `ts.NodeFlags.Declare` -- the spelling a comment would suggest
    // -- does not exist at all, which the first version of this helper found out
    // from the build rather than from reading.
    return node.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword) === true;
  }
  return false;
}

/**
 * Repository root, derived rather than configured.
 *
 * The annotation set is a property of the repository, not of this package, so the
 * scan has to start above `packages/`. Walking up until `pnpm-workspace.yaml` is
 * found keeps this correct if the test file moves, and fails loudly instead of
 * silently scanning the wrong tree if the marker ever disappears.
 */
function repoRoot(): string {
  let dir = join(__dirname, '..');
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) {
      return dir;
    }
    const parent = join(dir, '..');
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  throw new Error(
    'pnpm-workspace.yaml not found above this test; cannot scope the annotation scan',
  );
}

const ROOT = repoRoot();

/**
 * The expected annotation set, keyed by `<package>: <path-relative-to-src>`.
 *
 * `count` is exact rather than a minimum: a *decrease* is also a change worth
 * reviewing, because removing an annotation raises coverage and may mean the
 * guard became reachable — which would be a real behavioural finding, not a
 * cleanup.
 *
 * The extra file-level spec is separate from the line-level one because the two
 * make different claims: a `next` annotation asserts one statement is
 * unreachable, a `start` block asserts an entire file's worth of statements is
 * unreachable in every configuration the suite runs under. The second is a much
 * stronger claim and is worth reviewing on its own.
 */
const EXPECTED: Record<string, { count: number; reason: string }> = {
  // `cortex-core: graph/memory-graph.ts` used to be declared here with `count: 2`: the two
  // `?? []` fallbacks on `adjacency.get(...)` inside `spreadingActivation` and `shortestPath`.
  // Both are gone, and the removal is a deletion rather than a test, because the lookup cannot
  // miss: `activation` is seeded only for ids the adjacency map has, every neighbour added to it
  // came from an adjacency key, and the BFS queue starts at a node whose presence was checked.
  // What the annotation said was "unreachable via valid inputs"; what the code says now is why.
  // `cortex-core: math/stats.ts` used to be declared here with `count: 6`, and its
  // removal is worth a note because the count went to zero rather than changing. The file
  // itself has since moved to `cortex-eval/src/stats.ts` (`#25`), which changes nothing
  // about the note: the annotations were removed, and a removed annotation does not
  // return by being carried to another package.
  //
  // The six annotations were on the underflow guards in `betaContinuedFraction`
  // and the Welch df check. The previous note in this file was right that the
  // guards had been reachable when the annotation was first written, and right that
  // two real defects (`logGamma`'s reflection sign, `regularizedIncompleteBeta`'s
  // missing complementary branch) had to be fixed before the claim held.
  //
  // Where it stopped short is the remedy. A correct annotation is not a solution:
  // `@vitest/coverage-v8` honours neither `c8 ignore` nor `v8 ignore` here -- both
  // spellings produce byte-identical output -- so the six arms counted against the
  // denominator either way and held the file at 93.29% against a 95% rule. Keeping
  // code out of the denominator to make a percentage look right is the same move as
  // a `|| true` in CI, which is why the annotations were dropped instead of kept.
  //
  // The guards were extracted: the five identical clamps became
  // `clampAwayFromZero`, the df decision became `degenerateDfPValue`, and both are
  // driven directly by `stats-degenerate.test.ts`. Reachability was re-measured
  // rather than inferred -- a counter injected into each guard body stayed empty
  // across the suite while an always-executed positive control on the same channel
  // read 5. The protection is unchanged, now verified, and the file clears the
  // floor with no exclusions. `stats.ts` therefore has no entry: a file with no
  // annotations must not appear in this registry, which is what the pinned-count
  // assertion below enforces. (`#25` later moved that file to `cortex-eval`, which is why
  // this registry has no key for it in either package: the rule the paragraph above states
  // is about annotations, and the file arrived at having none.)
  'cortex-eval: fact-memory.ts': {
    count: 1,
    reason:
      'A set-union length guard in FactMemorySystem, where both input sets are ' +
      'non-empty by construction so the union cannot be empty. The single ' +
      '`next` form is deliberate: the guard is one statement, and a `start` ' +
      'block would also suppress the surrounding retrieval logic that the ' +
      'suite does exercise.',
  },
};

/**
 * Whole-file and whole-block suppressions, keyed the same way.
 *
 * These are not merely a different count — they are a different *kind* of claim,
 * and the file-level ones are the reason this list exists separately. A `start`
 * block is the annotation equivalent of `|| true` at file scope: it removes
 * statements from the denominator, so the reported percentage stops being a
 * statement about the tested code and becomes a statement about what was
 * excluded. Each one therefore needs to justify why the excluded code cannot be
 * tested *in this environment* rather than merely being inconvenient.
 */
const EXPECTED_BLOCK: Record<string, { count: number; reason: string }> = {
  // `cortex-ai` had two entries here until implementation step 4, both for the
  // peer-loading shims of the local model path. They are gone because the shims
  // are: `local/pipelines.ts` takes the module loader as a parameter, so the
  // option wiring (`dtype`, `pooling`, `topk`, `env`) is asserted directly, and
  // `resolveTransformersModule()` is called for real against the installed peer.
  // The package now reports 100/100/100/100 with no suppression of any kind --
  // which is the point of removing an annotation rather than rewriting its reason.
};

function tsFiles(dir: string, into: string[]): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      // Tests are not shipped code and are not coverage-instrumented, so an
      // annotation there cannot affect the gate this test protects.
      if (entry === '__tests__') {
        continue;
      }
      tsFiles(full, into);
      continue;
    }
    if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) {
      into.push(full);
    }
  }
  return into;
}

/**
 * Every `.ts` file with runtime code, across every workspace package.
 *
 * `dist` is skipped: it is build output, and an annotation there is a copy of one
 * in `src` that this test would otherwise double-count. Reading `src` only also
 * keeps the scan independent of whether a build has run.
 */
function sourceFiles(): string[] {
  const packagesDir = join(ROOT, 'packages');
  const out: string[] = [];
  for (const pkg of readdirSync(packagesDir).sort()) {
    const src = join(packagesDir, pkg, 'src');
    if (!statSync(join(packagesDir, pkg)).isDirectory() || !existsSync(src)) {
      continue;
    }
    tsFiles(src, out);
  }
  return out.sort();
}

/**
 * Any coverage-suppression hint, whichever provider prefix it uses.
 *
 * `istanbul` is included even though the v8 provider does not honour it. A
 * pattern that only matches the prefixes known to work would be blind to exactly
 * the annotations most likely to be mistaken -- which is how six of them sat
 * unreviewed. Seeing more than the runtime honours is the safe direction: the
 * extra matches reach the assertions below and have to be justified or removed.
 */
const ANNOTATION = /(?:\/\/|\/\*)\s*(?:c8|v8|istanbul)\s+ignore\b[^\n]*/g;

/** The blanket forms: a whole file, or an explicitly opened block. */
const BLANKET = /\bignore\s+(?:file|start)\b/;

interface Scanned {
  /** `<package>: <path>` -> the blanket annotations in that file. */
  block: Map<string, string[]>;
  /** `<package>: <path>` -> the line-scoped (`next`) annotations only. */
  line: Map<string, string[]>;
  /** `<package>: <path>` -> annotations carrying the `istanbul` prefix. */
  istanbul: Map<string, string[]>;
}

function packageOf(file: string): string {
  const rest = relative(join(ROOT, 'packages'), file);
  return rest.split('/')[0]!;
}

function scan(): Scanned {
  const block = new Map<string, string[]>();
  const line = new Map<string, string[]>();
  const istanbul = new Map<string, string[]>();
  for (const file of sourceFiles()) {
    const text = readFileSync(file, 'utf8');
    const matches = text.match(ANNOTATION);
    if (!matches || matches.length === 0) {
      continue;
    }
    // Keyed from `packages/`, so the key does not change if the repository moves.
    const key = `${packageOf(file)}: ${relative(join(ROOT, 'packages', packageOf(file), 'src'), file)}`;
    const blanks = matches.filter((m) => BLANKET.test(m));
    if (blanks.length > 0) {
      block.set(key, blanks);
    }
    const scoped = matches.filter((m) => !BLANKET.test(m));
    if (scoped.length > 0) {
      line.set(key, scoped);
    }
    const foreign = matches.filter((m) => /\bistanbul\s+ignore\b/.test(m));
    if (foreign.length > 0) {
      istanbul.set(key, foreign);
    }
  }
  return { block, line, istanbul };
}

function counts(map: Map<string, string[]>): Record<string, number> {
  return Object.fromEntries([...map].map(([file, matches]) => [file, matches.length]));
}

function declaredCounts(spec: Record<string, { count: number }>): Record<string, number> {
  return Object.fromEntries(Object.entries(spec).map(([file, s]) => [file, s.count]));
}

describe('the coverage-ignore annotation set is pinned', () => {
  it('contains exactly the declared files, with the declared counts', () => {
    const found = scan();
    // Compared as a whole object rather than file-by-file so a NEW file with an
    // annotation fails as visibly as a changed count in a known one. Both kinds
    // are asserted, so a `next` annotation cannot be laundered into a `start`
    // block without changing a pinned number.
    expect(counts(found.line)).toEqual(declaredCounts(EXPECTED));
    expect(counts(found.block)).toEqual(declaredCounts(EXPECTED_BLOCK));
  });

  it('scans every workspace package, not only the one this file lives in', () => {
    // Guards the scope fix directly: if `sourceFiles` ever regresses to a single
    // package, an annotation added elsewhere would vanish from the scan and the
    // assertion above would still pass against a smaller set.
    // The list is pinned rather than derived, and that is the point: adding a
    // package must be a deliberate edit here. `cortex-memory` was added when it
    // landed, and this test failed until it was — which is the guard working,
    // not a nuisance. A derived list would let a new package's annotations go
    // unscanned while every assertion above still passed.
    const packages = new Set(sourceFiles().map(packageOf));
    // `cortex-ingestion` was added when it landed in round 169: six packages, no ignore
    // annotations to scan yet, and the list is still a deliberate edit so a seventh cannot
    // arrive unscanned. `cortex-playground` was added when it landed in round 175, making
    // eight, and it carries no ignore annotations either. `cortex-export` was added when it
    // landed in round 184, making nine; round 186 merged `cortex-ingestion` and
    // `cortex-export` into `cortex-io`, making seven, and the merged package carries no
    // ignore annotations either. `cortex-otel` landed in round 232 as the optional OTEL adapter and
    // carries no ignore annotations either; the list is still pinned so a ninth cannot arrive
    // unscanned.
    expect([...packages].sort()).toEqual([
      'cortex-ai',
      'cortex-core',
      'cortex-eval',
      'cortex-io',
      'cortex-memory',
      'cortex-otel',
      'cortex-playground',
      'cortex-storage',
    ]);
  });

  it('declares a reason for every file that carries an annotation', () => {
    const found = scan();
    for (const file of found.line.keys()) {
      expect(EXPECTED[file], `no declared reason for ${file}`).toBeDefined();
      expect(EXPECTED[file]!.reason.length).toBeGreaterThan(20);
    }
    for (const file of found.block.keys()) {
      expect(EXPECTED_BLOCK[file], `no declared reason for ${file}`).toBeDefined();
      expect(EXPECTED_BLOCK[file]!.reason.length).toBeGreaterThan(20);
    }
  });

  it('annotates only with a stated reason, never bare', () => {
    // A bare `/* c8 ignore next */` states that code is unreachable without
    // saying why, which is the annotation equivalent of a comment-less `|| true`.
    // Every one in this repository carries a `--` rationale; that is asserted
    // here so the convention cannot decay into bare suppressions.
    const found = scan();
    for (const [file, matches] of [...found.line, ...found.block]) {
      for (const annotation of matches) {
        expect(annotation, `${file}: annotation has no rationale: ${annotation}`).toMatch(/--/);
      }
    }
  });

  it('uses no `istanbul` prefix, because the v8 provider does not honour it', () => {
    // This is the assertion that closes the six-annotation hole. `istanbul ignore
    // file` is read by nyc, not by vitest's v8 provider: all five instances in
    // `cortex-core` were deleted and the reported figure did not move by a single
    // counter (946/958 = 98.7474% before and after). An annotation whose effect
    // on the measured number is exactly zero while its effect on a reader is
    // "this was considered and exempted" is worse than no annotation.
    //
    // The assertion is an equality against an empty object rather than a
    // `toBeEmpty` on the found map, so a reintroduction reports the offending
    // file and text in the diff rather than just a count.
    expect(counts(scan().istanbul)).toEqual({});
  });

  it('does not suppress a whole file or block without declaring it', () => {
    // `c8 ignore file` / `c8 ignore start` suppress far more than a guard: they
    // remove statements from the denominator, so the reported percentage becomes
    // a statement about what was excluded rather than about what was tested.
    //
    // The blanket forms are therefore not banned outright -- the two optional-peer
    // shims genuinely cannot be executed in CI -- but they are held to a stronger
    // standard than a `next`: each one must appear in EXPECTED_BLOCK above with a
    // reason, and this test fails on any that does not. That is the difference
    // between a suppression and a reviewed suppression.
    const found = scan();
    for (const file of found.block.keys()) {
      expect(
        EXPECTED_BLOCK[file],
        `${file}: blanket suppression is not allowed: ${found.block.get(file)!.join(', ')}`,
      ).toBeDefined();
    }
    // And the converse: a declared blanket site that no longer carries one means
    // the file became testable, which is a change worth reviewing too.
    expect(counts(found.block)).toEqual(declaredCounts(EXPECTED_BLOCK));
  });

  it('leaves the type-only files unannotated because they compile to no statements', () => {
    // These five carried `/* istanbul ignore file */` and no longer do. The
    // reason they need no exemption is a property of the code, not of the
    // tooling, and this asserts it: each file consists solely of type-level
    // declarations, so there is no statement for a coverage provider to miss.
    // `coverage-final.json` records `statementMap: {}` for all five.
    //
    // This list was six. `packages/cortex-core/src/domain/provenance.ts` was the
    // sixth and is deleted -- see `docs/DECISION-PROVENANCE-NODE.md`. Its removal
    // is not a gap opening in this test: the assertion is "every file on this list
    // compiles to no statements", and a deleted file cannot violate it. Dropping it
    // from the list is the whole of the change, and it is recorded here rather than
    // done silently so the count in this comment stays honest.
    //
    // The check parses the file and classifies top-level nodes, rather than
    // pattern-matching the text. The text version was written first and failed
    // immediately -- on `answerTemporal?: (` in `cortex-eval/src/types.ts`, a
    // multi-line function-type member of an interface, which any line-oriented
    // rule reads as runtime code. That is the same lesson as this file's
    // statistics section: a claim about the code cannot be verified by
    // matching how the code is spelled. The AST is the compiler's own answer.
    for (const rel of [
      'packages/cortex-core/src/interfaces/embedding.ts',
      'packages/cortex-core/src/interfaces/llm.ts',
      'packages/cortex-core/src/interfaces/storage.ts',
      'packages/cortex-core/src/interfaces/vector.ts',
      'packages/cortex-eval/src/types.ts',
    ]) {
      const path = join(ROOT, rel);
      const source = ts.createSourceFile(
        path,
        readFileSync(path, 'utf8'),
        ts.ScriptTarget.ESNext,
        /* setParentNodes */ false,
      );
      // A type-level top-level node emits nothing. Anything else -- a variable,
      // a function, a call, an export assignment -- emits code, and a file that
      // emits code must be tested rather than exempted.
      const runtime = source.statements.filter((node) => !isTypeLevelExport(node));
      expect(
        runtime.map((node) => ts.SyntaxKind[node.kind]),
        `${rel}: declares runtime code, so it needs tests rather than an exemption`,
      ).toEqual([]);
    }
  });

  it('separates a 0% file that has no code from a 0% file that is untested', () => {
    // The text report renders `src/interfaces/*.ts` as `0 | 0 | 0 | 0`, and the
    // package summary is computed over every row including those four. A reader
    // scanning for the weakest file sees four files at zero and concludes the
    // package is failing on them. It is not, and the distinction is measurable
    // from the raw counters rather than from the rendered table: the text
    // percentage is `hits / total`, and for these files `total` is 0.
    //
    // The general rule this pins is worth stating because it is easy to get
    // backwards: **`0/0` and `0/n` both render as 0%, but only the second is a
    // gap.** `exclude`ing the first kind -- the usual reflex -- would be cosmetic,
    // since it changes a number without changing what is tested.
    //
    // The evidence is read from `coverage-final.json`, which the config enables
    // for exactly this reason. The test skips rather than fails when the file is
    // absent, so `vitest run` without `--coverage` is not a failure; the coverage
    // gate is what guarantees the file exists in CI.
    const jsonPath = join(__dirname, '..', '..', 'coverage', 'coverage-final.json');
    if (!existsSync(jsonPath)) {
      return;
    }
    const raw = JSON.parse(readFileSync(jsonPath, 'utf8')) as Record<
      string,
      { s: Record<string, number> }
    >;

    // A **filtered** invocation writes a report for the subset it ran: `vitest run <one file>
    // --coverage.include='src/knowledge/unit.ts'` leaves a report containing one entry, and the
    // assertions below would then measure that subset while claiming to measure the package --
    // failing on the `>= 4` floor for a reason that has nothing to do with annotations. The barrel
    // `src/index.ts` is in every full run and in no subset, so its absence identifies the case.
    // Skipping is the right response: the coverage gate is what guarantees the full report exists.
    if (!Object.keys(raw).some((file) => file.endsWith('/src/index.ts'))) {
      return;
    }

    let typeOnlyFilesChecked = 0;
    let untestedFilesFound = 0;
    for (const [file, entry] of Object.entries(raw)) {
      if (!file.includes('src/')) {
        continue;
      }
      const counters = Object.values(entry.s);
      if (counters.length === 0) {
        // No runtime statements at all, so no percentage can be meaningful.
        typeOnlyFilesChecked += 1;
        continue;
      }
      if (counters.every((hit) => hit === 0)) {
        untestedFilesFound += 1;
      }
    }

    // The four interface files are the whole of the `0/0` set, and none of them
    // is a gap. Asserted as a floor rather than an equality so adding another
    // pure-type module does not fail here for the wrong reason.
    expect(typeOnlyFilesChecked).toBeGreaterThanOrEqual(4);
    // The converse, and the reason this test is worth having: there must be no
    // file with real statements and none of them executed. That would be a
    // genuine hole hiding behind the same `0%` rendering.
    expect(untestedFilesFound, 'a file with runtime statements was never executed').toBe(0);
  });
});
