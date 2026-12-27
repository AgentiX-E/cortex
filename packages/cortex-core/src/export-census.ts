/**
 * A census of exported symbols and their non-test callers.
 *
 * Why this exists
 * ---------------
 * Roadmap B7 shipped a fully working annotation producer —
 * `discriminateContext` and `renderDiscriminatedContext` — that **nothing in
 * production ever called**. It was reachable only from its own unit tests and
 * from barrel re-exports. Every conventional signal said the work was done:
 *
 *   - the unit tests passed (they drove the producer directly, so they could not
 *     ask who else does),
 *   - statement coverage was 100% (a directly-tested unreachable function is
 *     indistinguishable from a reachable one to a line counter),
 *   - the feature switch changed the prompt text (so "is the switch wired?" got
 *     the answer "yes" — it was wired to a code path that never ran).
 *
 * The gap was not in any one function. It was between a function and its
 * absence of callers, and no existing gate looked at that edge.
 *
 * What this measures
 * ------------------
 * For every symbol a package source file exports, count the references to that
 * symbol from **non-test** source files other than the one that declares it.
 * A symbol with zero such references is an *orphan*: it can be deleted without
 * breaking any production code path, which means it is not doing any work.
 *
 * Deliberately excluded from the caller count, each for a measured reason:
 *
 *   - **Test files** (`__tests__/`, `*.test.ts`, `*.spec.ts`). Counting tests
 *     would make every symbol look called, which is the exact blindness this
 *     tool exists to remove.
 *   - **Barrel files** (`index.ts`). A re-export is a `export { x } from './x'`
 *     statement, i.e. a reference to `x` that is not a use of `x`. Counting it
 *     makes the census vacuous, because every public symbol is by definition in
 *     a barrel.
 *   - **The declaring file.** A recursive function that calls itself is not
 *     thereby reachable.
 *
 * What this deliberately does NOT measure
 * ---------------------------------------
 * Reachability. A symbol referenced only by another orphan is still an orphan in
 * the sense of not being reachable from an entry point, but this census counts
 * it as called. Computing true reachability needs a root set (CLI entry points,
 * the benchmark runner, the public API surface) and that judgement belongs to
 * the roadmap, not to a mechanical gate. This tool answers one narrow, exactly
 * checkable question — "does any non-test code mention this?" — and a zero there
 * is unambiguous. It is a *necessary* condition for a symbol doing work, not a
 * sufficient one.
 *
 * The output is intentionally a report rather than a pass/fail: see
 * `tools/export-census.mjs --check` for how known-good orphans are reconciled
 * against `tools/export-census-baseline.json`, and
 * `tools/rebuild-export-census-baseline.py` for how that baseline is rebuilt
 * after a deliberate change.
 */

/** One exported symbol, attributed to the file that declares it. */
export type ExportedSymbol = {
  /** The symbol name as written at the declaration. */
  readonly name: string;
  /** Repository-relative path with forward slashes, e.g. `packages/x/src/y.ts`. */
  readonly file: string;
  /** 1-based line of the declaration, for reporting. */
  readonly line: number;
  /** What kind of declaration introduced the name. */
  readonly kind: ExportKind;
};

/** The declaration forms this census understands. */
export type ExportKind =
  'function' | 'class' | 'const' | 'let' | 'var' | 'enum' | 'interface' | 'type';

/** A symbol with the number of distinct non-test, non-barrel, non-self callers. */
export type SymbolCensusEntry = {
  readonly symbol: ExportedSymbol;
  /** Distinct qualifying caller files. Zero means the symbol is an orphan. */
  readonly callerCount: number;
  /** The qualifying caller files, sorted, for the failure message. */
  readonly callers: readonly string[];
  /**
   * The callers that are the product: everything outside `tools/` and `cortex-eval`.
   *
   * Empty while `callers` is not is a **boundary breach**, not an orphan: the
   * symbol is reachable, but only by the harness. That state has no name in the
   * vocabulary above -- `callerCount > 0` reads as "in use" -- and it is the
   * state every capability the instrument owns is in, so it needs one.
   *
   * The two lists partition `callers`. Anything counted in one is not counted in
   * the other, and their lengths sum to `callerCount`, so a caller cannot land in
   * neither and be reported as nothing.
   *
   * Absent on entries assembled by hand or read from an older record, like
   * `referencedLocally` below. Read absent as **product**: the other reading
   * invents a boundary breach out of a missing field, and "the harness owns this"
   * is a claim that has to be paid for with a caller list.
   */
  readonly productCallers?: readonly string[];
  /** The callers that are the instrument: `tools/**` and `packages/cortex-eval/**`. */
  readonly instrumentCallers?: readonly string[];
  /**
   * For an orphan, whether its own declaring file still refers to it.
   *
   * This is the distinction that turns an undifferentiated debt number into a
   * pair of findings. `true` means the symbol is used but need not be exported —
   * deleting the `export` keyword is the whole remedy. `false` means nothing
   * mentions it anywhere and the symbol is dead.
   *
   * Absent on symbols that have a caller, where the question is moot, and on
   * entries assembled by hand. Read absent as `false`: an unclassified orphan is
   * debt until something shows otherwise.
   */
  readonly referencedLocally?: boolean;
};

/** A per-package rollup, so a failure names the package that regressed. */
export type PackageCensus = {
  readonly packageName: string;
  readonly entries: readonly SymbolCensusEntry[];
};

/** The whole-repository census, grouped by package and sorted deterministically. */
export type CensusReport = {
  readonly packages: readonly PackageCensus[];
  readonly totalSymbols: number;
  /** Orphans, split by the two counts below. Their sum is always this number. */
  readonly orphanCount: number;
  /** Orphans still used inside their own file: an unnecessary `export`. */
  readonly referencedLocallyCount: number;
  /** Orphans nothing refers to anywhere: a dead-code candidate. */
  readonly unreferencedCount: number;
  /**
   * Exports whose only callers are the instrument.
   *
   * Deliberately **not** folded into `orphanCount`. An orphan is unreachable by
   * anybody; an instrument-only export is reached on every benchmark run, by code
   * the customer does not install. Adding them would inflate the dead-code debt
   * and delete the finding. Measured on this repository when the partition
   * arrived, `DisclosureSession` had three callers and none of them was product.
   */
  readonly instrumentOnlyCount: number;
  /**
   * The subset of `instrumentOnlyCount` that is **declared in a product package**.
   *
   * This is the boundary breach as a number, and the other one is not. Most of
   * `instrumentOnlyCount` is the harness's own internals -- an eval file called
   * only by eval files is the instrument being self-contained, which is what it
   * should be. A symbol declared in `cortex-memory` and reached only from
   * `cortex-eval` is a capability that exists for the measurement. On this
   * repository the two numbers are 57 and 326; quoting the larger one as a breach
   * would accuse the harness of owning its own code.
   */
  readonly productInstrumentOnlyCount: number;
};

/** Extensions treated as source. Only TypeScript, which is all this repo has. */
const SOURCE_EXTENSION = /\.tsx?$/;

/**
 * Extensions treated as callers but never as declaration sites.
 *
 * `tools/*.mjs` are shipped scripts, not tests: `tools/export-census.mjs` and
 * `tools/read-b7-criterion.mjs` both import from the packages' `dist` output, so
 * they are production consumers of the symbols those packages export. Excluding
 * them would report the entire public API of the census itself as orphaned, and
 * a gate that flags its own tooling is one nobody keeps.
 *
 * They are callers only because a `.mjs` file cannot declare a TypeScript
 * symbol, so treating them as declaration sites would contribute nothing.
 */
const CALLER_ONLY_EXTENSION = /\.mjs$/;

/**
 * Declaration heads this census recognises, longest-first so that
 * `abstract class` is matched before `class` would be tried.
 *
 * Each pattern must capture the declared name in group 1. Ordering matters:
 * `async function` and `function` both exist and must not both fire on the same
 * line, so the alternation is anchored and consumed left to right.
 */
const DECLARATION_PATTERNS: readonly { readonly kind: ExportKind; readonly source: string }[] = [
  {
    kind: 'function',
    source: 'export\\s+(?:declare\\s+)?(?:async\\s+)?function\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
  },
  {
    kind: 'class',
    source: 'export\\s+(?:declare\\s+)?(?:abstract\\s+)?class\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
  },
  { kind: 'interface', source: 'export\\s+interface\\s+([A-Za-z_$][A-Za-z0-9_$]*)' },
  { kind: 'type', source: 'export\\s+type\\s+([A-Za-z_$][A-Za-z0-9_$]*)' },
  { kind: 'enum', source: 'export\\s+enum\\s+([A-Za-z_$][A-Za-z0-9_$]*)' },
  { kind: 'const', source: 'export\\s+(?:declare\\s+)?const\\s+([A-Za-z_$][A-Za-z0-9_$]*)' },
  { kind: 'let', source: 'export\\s+let\\s+([A-Za-z_$][A-Za-z0-9_$]*)' },
  { kind: 'var', source: 'export\\s+var\\s+([A-Za-z_$][A-Za-z0-9_$]*)' },
];

const DECLARATION_REGEXES = DECLARATION_PATTERNS.map((pattern) => ({
  kind: pattern.kind,
  // Anchored to the start of a line (allowing leading whitespace) so that a
  // mention of "export" inside a string or comment mid-line cannot declare a
  // symbol. Declarations in this repo are always at the top level.
  regex: new RegExp(`^\\s*${pattern.source}`),
}));

/**
 * Whether a path is a source file this census should read for declarations.
 *
 * @param path repository-relative path with forward slashes.
 */
export function isSourceFile(path: string): boolean {
  return SOURCE_EXTENSION.test(path);
}

/**
 * Whether a path is a script that may call a symbol but declares none.
 *
 * `tools/*.mjs` consume the packages through `dist`. They are counted as callers
 * so the public API they use is not reported as orphaned.
 *
 * @param path repository-relative path with forward slashes.
 */
export function isCallerOnlyFile(path: string): boolean {
  return CALLER_ONLY_EXTENSION.test(path);
}

/**
 * Whether a path belongs to the instrument rather than the product.
 *
 * Two trees, and the boundary is a fact about installation rather than taste:
 * `packages/cortex-eval/**` is the harness and `tools/**` are the scripts that
 * drive it. Neither ships to a user who installs the product, so a symbol whose
 * only references are here is a capability the customer cannot reach -- however
 * many callers it has and however green its tests are.
 *
 * Matched on the **leading** path segments, not on a substring: a product file at
 * `packages/cortex-core/src/tools/helpers.ts` contains the word `tools` and is
 * product, and a substring test would classify it as instrument and quietly move
 * a capability across the boundary in the permissive direction.
 *
 * @param path repository-relative path with forward slashes.
 */
export function isInstrumentFile(path: string): boolean {
  if (path.startsWith('tools/')) return true;
  return /^packages\/cortex-eval\//.test(path);
}

/**
 * Whether a path is a test file, and so must not be counted as a caller.
 *
 * Matches the repo's **three** conventions: a `__tests__` directory anywhere in the
 * path, a `*.test.ts` / `*.spec.ts` suffix anywhere in the tree, and a `test/`
 * directory at the root of a package (`packages/<pkg>/test/**`).
 *
 * ## Why the third spelling is here, and what its absence was costing
 *
 * The first two were the ones this file's author knew about; the third was in use in
 * four packages and unrecognised, so every script under it was counted as a **product
 * caller**. That is not a cosmetic error, because "the product calls this" is the
 * single fact the capability ledger derives its `product` verdict from: a probe script
 * that imports the SQLite adapter was enough to contradict the record that only the
 * instrument uses it (`§19.6`, where moving one probe into `src/__tests__` was the
 * workaround available at the time), and seven of `cortex-ai`'s provider-wiring
 * exports looked reached by the product when the only file that touched them was
 * `packages/cortex-ai/test/profile/`.
 *
 * Matched on the package root rather than on any `test/` segment, for the reason
 * `isInstrumentFile` matches leading segments: `packages/cortex-core/src/test/...`
 * would be a source directory that happens to be called `test`, and treating it as
 * disposable is the permissive direction of the same mistake.
 *
 * @param path repository-relative path with forward slashes.
 */
export function isTestFile(path: string): boolean {
  if (/(^|\/)__tests__\//.test(path)) return true;
  if (/^packages\/[^/]+\/test\//.test(path)) return true;
  return /\.(test|spec)\.tsx?$/.test(path);
}

/**
 * Whether a path is a barrel that only re-exports.
 *
 * `index.ts` is the convention here. Re-export statements are references to a
 * symbol but not uses of it, so counting them would make every public symbol
 * appear called.
 *
 * @param path repository-relative path with forward slashes.
 */
export function isBarrelFile(path: string): boolean {
  return /(^|\/)index\.tsx?$/.test(path);
}

/**
 * Which lines sit inside an `declare module '…' { … }` block.
 *
 * A `.d.ts` that says `declare module '@huggingface/transformers' { export function
 * pipeline(...) }` is declaring **another package's** module, and the names in it
 * are not exports of the package the file lives in. The census read them as four
 * exports of `cortex-ai` (`env`, `pipeline`, `AutoTokenizer`,
 * `AutoModelForSequenceClassification`), each credited to whichever file happened
 * to say the word -- `env` collected twelve "callers" that were all reading their
 * own environment.
 *
 * Braces are counted on a text with comments and string bodies already blanked, so
 * a brace in a docblock cannot open or close a block, and line numbering is
 * preserved by both blankings (see `stripStringContent`).
 */
function ambientModuleLines(source: string): readonly boolean[] {
  const lines = stripStringContent(stripComments(source)).split('\n');
  const inside: boolean[] = [];
  let depth = 0;
  let open = false;
  for (const line of lines) {
    if (!open && /^\s*declare\s+module\s+['"]/.test(line)) {
      open = true;
      depth = 0;
    }
    if (!open) {
      inside.push(false);
      continue;
    }
    for (const character of line) {
      if (character === '{') depth += 1;
      else if (character === '}') depth -= 1;
    }
    inside.push(true);
    if (depth <= 0 && line.includes('}')) open = false;
  }
  return inside;
}

/**
 * Extracts every top-level exported symbol from one file's text.
 *
 * Pure and synchronous: takes text, returns symbols. It does not read the
 * filesystem, so a test can drive it with a literal string.
 *
 * Re-exports (`export { a, b } from './x'`) and default exports are not
 * included. A re-export declares no *new* symbol — it is a reference to one
 * declared elsewhere, and that elsewhere is where the census attributes it, so
 * including it here would double-count the same name. A default export is
 * addressed by consumers through a local name of their choosing, which no
 * name-based census can follow.
 *
 * @param source the file's full text.
 * @param path repository-relative path, used only to attribute each symbol.
 * @returns symbols in file order, ties broken by declaration order.
 */
export function extractExportedSymbols(source: string, path: string): readonly ExportedSymbol[] {
  const found: ExportedSymbol[] = [];
  const lines = source.split('\n');
  const ambient = ambientModuleLines(source);
  for (let index = 0; index < lines.length; index += 1) {
    // An ambient block declares someone else's module. See `ambientModuleLines`.
    if (ambient[index] === true) continue;
    // Non-null is correct here, not a cast to silence the checker: `index` is
    // bounded by `lines.length`, so the element exists. A `?? ''` fallback would
    // be an unreachable branch — the kind of dead guard that inflates a
    // coverage denominator without ever running.
    const line = lines[index] as string;
    for (const { kind, regex } of DECLARATION_REGEXES) {
      const match = regex.exec(line);
      if (match === null) continue;
      // Every pattern in DECLARATION_PATTERNS has exactly one capture group, so
      // a match always carries a name. Asserting that here keeps the invariant
      // where it is defined rather than adding a guard no input can reach.
      const name = match[1] as string;
      found.push({ name, file: path, line: index + 1, kind });
      // One declaration per line: stop at the first pattern that fires, so
      // `export async function f` is recorded once and not also as a const.
      break;
    }
  }
  return found;
}

/**
 * Finds the last line of the block opened by a declaration.
 *
 * Counts braces from the declaration line forward and returns the line on which
 * the depth opened there first returns to zero. That span is the declaration's
 * own body, and every mention of the symbol inside it is either the declaration
 * itself or the symbol referring to itself.
 *
 * Lexical, not syntactic, and deliberately so. Bringing in a TypeScript parser
 * would make this the only thing in the module that is neither pure nor
 * synchronous, and the tests that drive it with literal strings would have to
 * grow a parser dependency. The cost is that a brace inside a string or a
 * template literal could shift the answer. The consequence is bounded and in the
 * safe direction: a drifted span is too *large*, so a mention that should count
 * falls inside the body and the symbol is classified `unreferenced` — the class
 * whose members get read. The other direction would hide debt.
 *
 * @param lines the file's lines, without terminators.
 * @param declarationLine the 0-based index of the declaration.
 * @returns the 0-based index of the line closing the block, or the last line if
 *   the braces never balance (a truncated file, where being generous is safe).
 */
export function bodyEndLine(lines: readonly string[], declarationLine: number): number {
  let depth = 0;
  let opened = false;
  for (let index = declarationLine; index < lines.length; index += 1) {
    const line = lines[index] as string;
    for (const character of line) {
      if (character === '{') {
        depth += 1;
        opened = true;
      } else if (character === '}') {
        depth -= 1;
        if (opened && depth === 0) return index;
      }
    }
  }
  return Math.max(declarationLine, lines.length - 1);
}

/**
 * The lines of a declaration that belong to the declaration itself.
 *
 * A single-line signature ends the span on the declaration line. A signature
 * whose brace is on a later line, or whose body spans lines, extends it. Without
 * the second case a multi-line `export function f(\n  a: number[],\n) {` would
 * mark the rest of the file as "inside the body" and the symbol would read as
 * unreferenced.
 *
 * @param lines the file's lines, without terminators.
 * @param declarationLine the 0-based index of the declaration.
 */
function declarationSpanEnd(lines: readonly string[], declarationLine: number): number {
  const declaration = lines[declarationLine] as string;
  const opensHere = declaration.includes('{');
  const continues =
    declarationLine + 1 < lines.length && (lines[declarationLine + 1] as string).includes('{');
  if (!opensHere && !continues) return declarationLine;
  return bodyEndLine(lines, declarationLine);
}

/**
 * Whether a symbol's own declaring file still refers to it somewhere.
 *
 * "Somewhere" excludes the declaration line and excludes the declaration's own
 * body, so that a plain `export function f()` does not count as a reference to
 * itself and self-recursion does not count as a reference from outside. Every
 * other line, before or after the declaration, does count.
 *
 * A mention in a comment does NOT count, and neither does a mention in a string
 * body; a mention in a `${...}` substitution does, because that is code.
 * Comments are blanked by `stripComments` and string bodies by
 * `stripStringContent` before this runs, so documenting a symbol no longer
 * retires its finding — the previous version of this function counted comments,
 * which meant prose could silently change what the census measured. An earlier
 * draft of this file named four orphans in its own documentation and made all
 * four read as called, and the response at the time was a rule that prose must
 * never name an orphan. That rule is withdrawn: it was a workaround for a
 * matcher bug, and its cost was that the tool hid dead code exactly when
 * somebody took the trouble to describe it.
 *
 * String bodies were counted here for one round longer than comments were, on
 * the argument that the text-hashing helper in cortex-eval is called six times
 * inside template literals. That argument was about substitutions, not bodies —
 * `` `t-${hashText(turn)}` `` — and `stripStringContent` keeps substitutions, so
 * the feared regression did not exist. The cost of counting bodies was real: see
 * that function's note on `Comparability`.
 *
 * @param symbol the symbol to classify; `symbol.line` is 1-based.
 * @param declaringFileText the full text of the file that declares it.
 */
export function isReferencedLocally(symbol: ExportedSymbol, declaringFileText: string): boolean {
  const lines = declaringFileText.split('\n');
  const declarationLine = symbol.line - 1;
  if (declarationLine < 0 || declarationLine >= lines.length) return false;
  const bodyEnd = declarationSpanEnd(lines, declarationLine);
  const pattern = identifierPattern(symbol.name);
  for (let index = 0; index < lines.length; index += 1) {
    if (index === declarationLine) continue;
    if (index > declarationLine && index <= bodyEnd) continue;
    if (pattern.test(lines[index] as string)) return true;
  }
  return false;
}

/**
 * Counts, for each symbol, the non-test source files that reference it.
 *
 * A "reference" is a whole-word occurrence of the name in a file that is not
 * the declaring file, not a test and not a barrel. Whole-word matching is
 * enforced with identifier boundaries so `norm` does not match `normalize`, and
 * `\b` is not used directly because `$` is a valid identifier character that
 * `\b` would not treat as a word character.
 *
 * This deliberately does not parse imports, and it does not distinguish a call
 * from any other mention *inside code*. A symbol named only in a comment has no
 * caller, and so does a symbol named only inside a string body: comments are
 * blanked by `stripComments` and string bodies by `stripStringContent`, while
 * `${...}` substitutions inside template literals survive as the code they are.
 * See `stripStringContent` for the two measurements that forced the second
 * blanking, including the sentence that retired `Comparability` from the ledger.
 *
 * Both blankings remove false **negatives** — the direction that hides a finding
 * and reports a clean run. What remains is the opposite risk, a computed-property
 * access that reads as dead; it is documented on `stripStringContent` and no such
 * access exists here today. The earlier draft of this comment argued the reverse,
 * that counting strings was "the safe direction", and the argument was wrong for
 * the same reason the comment-counting rule was wrong: a gate that cannot see a
 * dead symbol is not conservative, it is blind.
 *
 * A zero here is then split in two by `isReferencedLocally`, because "no caller"
 * conflates two very different findings — a symbol that is used but needlessly
 * exported, and a symbol nothing uses at all. Measured on this repository before
 * the split existed, 235 orphans and 0 defects were the same statement, and the
 * 31 names nothing refers to anywhere could not be read out of it.
 *
 * @param symbols the symbols to count callers for.
 * @param files every source file in the repository, with its text.
 * @returns one entry per symbol, in the same order as `symbols`.
 */
/** The directory of a repository-relative path. */
function dirOf(path: string): string {
  const at = path.lastIndexOf('/');
  return at === -1 ? '' : path.slice(0, at);
}

/** Resolve `.` and `..` in a repository-relative path without a path library. */
function normalisePath(path: string): string {
  const parts: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.join('/');
}

/**
 * A built path mapped back to the source that produced it.
 *
 * `tools/*.mjs` import `packages/<pkg>/dist/*.js`, so an import-aware rule that
 * only resolves `.ts` specifiers finds nothing in the one place tools live and
 * reports every symbol they use as orphaned. The mapping is the tsc layout, which
 * is fixed in this repository's `tsconfig.json` files.
 */
function sourceOf(path: string): string {
  const built = /^packages\/([\w-]+)\/(?:dist|lib)\/(.*)\.(?:js|mjs|cjs)$/.exec(path);
  if (built !== null) return `packages/${built[1]}/src/${built[2]}.ts`;
  return path.replace(/\.(?:js|mjs|cjs)$/, '.ts');
}

/** Every `from '…'` specifier in a file's text, comments removed. */
function specifiersIn(text: string): readonly string[] {
  const blanked = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const found: string[] = [];
  const pattern = /\bfrom\s+['"]([^'"]+)['"]/g;
  for (let match = pattern.exec(blanked); match !== null; match = pattern.exec(blanked)) {
    // `noUncheckedIndexedAccess` is off, but a capture group can be undefined at
    // runtime for a `from ''` -- and the empty specifier is not a module.
    if (match[1] !== undefined && match[1] !== '') found.push(match[1]);
  }
  return found;
}

/**
 * The modules one specifier can name, as repository paths that exist.
 *
 * Only two shapes occur here: a relative path (`./memory`, `./disclosure`,
 * `../core/dist/x.js`) and a workspace package (`@agentix-e/cortex-core`). A
 * directory resolves to its `index.ts`, which is the barrel hop the audit's
 * `P1-census` bar requires to survive.
 */
function resolveSpecifier(
  from: string,
  specifier: string,
  texts: ReadonlyMap<string, string>,
): readonly string[] {
  const candidates: string[] = [];
  if (specifier.startsWith('.')) {
    const base = normalisePath(`${dirOf(from)}/${specifier}`);
    const stem = sourceOf(base);
    // `sourceOf` already maps a built path to a `.ts` source, so appending `.ts`
    // to it produces `x.ts.ts` and silently resolves nothing. That mistake cost
    // 22 symbols their callers on the first run of this rule, and every one of
    // them was a file imported from a `dist` path -- the tools.
    if (/\.tsx?$/.test(stem)) {
      candidates.push(stem);
    } else {
      candidates.push(stem, `${stem}.ts`, `${stem}.tsx`);
    }
    candidates.push(`${stem}/index.ts`, `${stem}/index.tsx`);
    return candidates.filter((candidate) => texts.has(candidate));
  }
  const workspace = /^@agentix-e\/([\w-]+)(\/.*)?$/.exec(specifier);
  if (workspace === null) return [];
  const subpath = workspace[2] ?? '';
  const root = `packages/${workspace[1]}/src`;
  if (subpath === '') return [`${root}/index.ts`].filter((candidate) => texts.has(candidate));
  // A subpath export (`@agentix-e/cortex-storage/sqlite`) is declared in that
  // package's `exports` map, which this pure function cannot read. The suffix
  // search over the paths it was given is exact for the shapes in use and falls
  // back to the package entry, which is where a missed subpath would land anyway.
  const suffix = subpath.replace(/^\//, '');
  const matches = [...texts.keys()]
    .filter((path) => {
      const relative = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null;
      if (relative === null) return false;
      return (
        relative === `${suffix}.ts` ||
        relative === `${suffix}/index.ts` ||
        relative.endsWith(`/${suffix}.ts`) ||
        relative.endsWith(`/${suffix}/index.ts`)
      );
    })
    .sort();
  return matches.length > 0 ? matches : [`${root}/index.ts`].filter((p) => texts.has(p));
}

/**
 * Every module whose declarations `file` can see, following **export** statements.
 *
 * This is the repair for `AUDIT-CENSUS-CALLER-BY-NAME.md`'s registered
 * `P1-census`, and the shape of it is dictated by that document's second bar: the
 * 118 cross-package uses must keep counting, so the walk cannot stop at "the file
 * imports the package". It follows `export … from` and `export * from`, which is
 * exactly how a declaration travels from its module to a name a caller can import.
 *
 * A plain import does not propagate: if `a.ts` imports `x` from `./b` and only
 * re-*exports* it, a file importing `a.ts` can see `x` -- and if `a.ts` merely
 * uses it, it cannot. That distinction is the difference between a barrel and a
 * module.
 */
function visibleModules(
  file: string,
  texts: ReadonlyMap<string, string>,
  memo: Map<string, readonly string[]>,
): readonly string[] {
  const cached = memo.get(file);
  if (cached !== undefined) return cached;
  // Seeded before the recursion so a re-export cycle terminates instead of
  // recursing until the stack dies.
  memo.set(file, [file]);
  // Cast, not a fallback: the map's key set *is* the file set, and every path this
  // function is called with came out of `resolveSpecifier`, which reads that map.
  // A `?? ''` fallback here is a branch nothing can take, and an unreachable branch
  // inflates the denominator it is measured on; a guard is worse still, because it
  // reads as a state a reader would have to reason about.
  const text = texts.get(file) as string;
  const reached = new Set<string>([file]);
  for (const specifier of specifiersIn(text)) {
    for (const target of resolveSpecifier(file, specifier, texts)) {
      // No self-import guard: a file that imports itself reaches the memo entry
      // seeded above and stops there, so the guard would be a branch that nothing
      // can take.
      for (const module of visibleModules(target, texts, memo)) reached.add(module);
    }
    // An import that is not a re-export still names a module whose declarations
    // the file can use, so it is collected here and filtered by the caller of
    // this function -- see `importedModules`.
  }
  const closure = [...reached].sort();
  memo.set(file, closure);
  return closure;
}

/**
 * The modules a file imports from, without the ones it merely re-exports.
 *
 * The split matters for the caller question and not for the visibility question:
 * a barrel imports everything it re-exports, so the two sets coincide there, but a
 * module that imports a symbol to pass it on has a caller's relationship to it.
 */
function importedModules(file: string, texts: ReadonlyMap<string, string>): readonly string[] {
  const text = texts.get(file) as string;
  const memo = new Map<string, readonly string[]>();
  const modules = new Set<string>();
  for (const specifier of specifiersIn(text)) {
    for (const target of resolveSpecifier(file, specifier, texts)) {
      for (const module of visibleModules(target, texts, memo)) modules.add(module);
    }
  }
  return [...modules].sort();
}

/** A source file as the census reads it: repository-relative path plus its text. */
type CallerFile = { readonly path: string; readonly text: string };

/** The per-file work `countCallers` shares across symbols: strip, imports, token index. */
type CallerPrep = {
  readonly countable: readonly CallerFile[];
  readonly imported: ReadonlyMap<string, ReadonlySet<string>>;
  readonly filesByToken: ReadonlyMap<string, readonly string[]>;
};

/**
 * Remembers the preparation of a file list.
 *
 * `tools/export-census.mjs` calls `censusPackage` once per package with the *same*
 * list object, and `countCallers` would otherwise strip every file, resolve every
 * import closure and tokenise every text again for each of the eight packages:
 * 8 × ~2 s of shared work that does not depend on the package. Keyed by the array
 * identity, because the files are read-only snapshots; a new list is prepared
 * fresh, so a caller that supplies different files never sees a stale index.
 */
const CALLER_PREP = new WeakMap<readonly CallerFile[], CallerPrep>();

function callerPrep(files: readonly CallerFile[]): CallerPrep {
  const cached = CALLER_PREP.get(files);
  if (cached !== undefined) return cached;
  const countable = files
    .filter(
      (file) =>
        (isSourceFile(file.path) || isCallerOnlyFile(file.path)) &&
        !isTestFile(file.path) &&
        !isBarrelFile(file.path),
    )
    // Comments are blanked before matching, so a symbol named in prose is not
    // counted as called. See `stripComments` for the measurement that motivated
    // this; the short version is that describing an export in a comment used to
    // remove it from the orphan report.
    //
    // String bodies are blanked for the same reason and after the comments, in
    // that order: a comment can contain a quote and a string can contain a
    // comment marker, so the comment scanner must decide what is a comment while
    // the strings are still intact. See `stripStringContent`.
    .map((file) => ({ path: file.path, text: stripStringContent(stripComments(file.text)) }));
  // The import closure is computed once per file, not once per symbol: 1,194
  // symbols against 600 files is 700k resolutions otherwise, and the answer does
  // not depend on the symbol.
  // One structure, not a set of paths and a map of texts: two views of the same
  // list can drift, and the drift would be a code path that only runs when they do.
  const texts = new Map(files.map((file) => [file.path, file.text]));
  const imported = new Map(
    countable.map((file) => [file.path, new Set(importedModules(file.path, texts))]),
  );
  // Testing every symbol's whole-word pattern against every file is quadratic:
  // around 3,000 symbols against 500 files made one census run ~29 s on the
  // development machine and crossed the gate test's 30 s timeout on CI (run
  // 52073786735). A file's tokens never change between symbols, so scan each
  // countable file once into token -> paths. A name made only of token
  // characters looks its candidates up directly: the tokenizer splits on exactly
  // the characters `identifierPattern` refuses beside a name, so "token equals
  // the name" is the same predicate as the pattern without rescanning text. A
  // name with any other character keeps the pattern scan, so behaviour stays
  // exact for it.
  const TOKEN = /[A-Za-z0-9_$]+/g;
  const filesByToken = new Map<string, string[]>();
  for (const file of countable) {
    for (const match of file.text.matchAll(TOKEN)) {
      const token = match[0] as string;
      const bucket = filesByToken.get(token);
      if (bucket === undefined) {
        filesByToken.set(token, [file.path]);
      } else if (bucket[bucket.length - 1] !== file.path) {
        bucket.push(file.path);
      }
    }
  }
  const prep: CallerPrep = { countable, imported, filesByToken };
  CALLER_PREP.set(files, prep);
  return prep;
}

export function countCallers(
  symbols: readonly ExportedSymbol[],
  files: readonly { readonly path: string; readonly text: string }[],
): readonly SymbolCensusEntry[] {
  const { countable, imported, filesByToken } = callerPrep(files);
  const PLAIN_NAME = /^[A-Za-z0-9_$]+$/;
  return symbols.map((symbol) => {
    const candidates = PLAIN_NAME.test(symbol.name)
      ? (filesByToken.get(symbol.name) ?? [])
      : countable
          .filter((file) => identifierPattern(symbol.name).test(file.text))
          .map((file) => file.path);
    const callers = candidates
      // The name match is necessary and not sufficient. See
      // `AUDIT-CENSUS-CALLER-BY-NAME.md`: a file that spells a name is not a
      // caller of it, and the proof is an import. The direction of this
      // extra condition is the safe one -- it can only remove a caller, and
      // the test that compares the ledger against its baseline fails in both
      // directions, so a removal has to be explained rather than absorbed.
      .filter((path) => path !== symbol.file && imported.get(path)?.has(symbol.file) === true)
      .sort();
    // The partition is computed once, here, so that every branch below carries
    // both lists and no caller can be dropped between them.
    const productCallers = callers.filter((caller) => !isInstrumentFile(caller));
    const instrumentCallers = callers.filter((caller) => isInstrumentFile(caller));
    if (callers.length > 0) {
      return { symbol, callerCount: callers.length, callers, productCallers, instrumentCallers };
    }
    const declaringFile = files.find((file) => file.path === symbol.file);
    if (declaringFile === undefined) {
      // The declaring file was not passed in, which happens when a caller builds
      // a report by hand. Nothing can be said about local use, and an unreadable
      // orphan must not be reported as dead, so it is left unclassified: the
      // report reads the absence as `unreferenced`, the direction that gets
      // checked.
      return { symbol, callerCount: callers.length, callers, productCallers, instrumentCallers };
    }
    return {
      symbol,
      callerCount: callers.length,
      callers,
      productCallers,
      instrumentCallers,
      // The declaring file is normalised for the same reason: `isReferencedLocally`
      // asks whether the symbol is used *as code* inside its own file, and a
      // doc comment or a thrown message restating the name is not a use. Without
      // this, extracting a guarded body into a helper and documenting it would
      // classify the helper as locally referenced even if nothing called it.
      referencedLocally: isReferencedLocally(
        symbol,
        stripStringContent(stripComments(declaringFile.text)),
      ),
    };
  });
}

/**
 * Builds a whole-word matcher for an identifier.
 *
 * JavaScript's `\b` treats `$` as a non-word character, so `\bcost\b` would
 * match inside `$cost` and the pattern would be wrong for a language where `$`
 * is a legal identifier character. The explicit character-class boundaries below
 * are the correct form.
 *
 * @param name the identifier to match.
 */
export function identifierPattern(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`);
}

/**
 * Replaces every comment with spaces, preserving offsets and string literals.
 *
 * The census decides whether a symbol has a caller by matching its name against
 * a file's text. Matching the raw text counts a **mention in a comment** as a
 * call, and that produces false negatives in the one direction the gate cannot
 * afford: a symbol that is genuinely dead stops being reported as an orphan as
 * soon as anyone writes its name in a sentence.
 *
 * This was not hypothetical. Adding two exports to `stats.ts` and describing them
 * in `vitest.config.ts` made the census report them as *called*, with
 * `vitest.config.ts` listed as the caller — a file that contains no statement
 * referencing either name. Four of the five files matching `clampAwayFromZero` by
 * raw text matched only in prose; one was real.
 *
 * ## Why spaces rather than deletion
 *
 * Comment bodies are replaced character-for-character with spaces instead of
 * being removed, so every offset after a comment stays valid. A caller that
 * reports a match can therefore still locate it in the original text, and a
 * multi-line block comment does not merge the code on either side of it into a
 * single line — which would be a new false *positive* (two identifiers joined
 * across a removed comment would match a pattern neither of them matches alone).
 *
 * ## Why string literals are copied through
 *
 * A quoted string is not a comment and its contents are real. Copying them
 * verbatim also keeps the scanner out of trouble on the two cases that break
 * naive stripping: `'a // b'` is not a comment, and an apostrophe in a comment
 * body (`// don't`) must not open a string. Handling strings *inside* comment
 * skipping is what makes the second case safe.
 *
 * A consequence worth stating: this function never makes a string body stop
 * counting, because that is not its job — offsets must survive and the scanner
 * must not confuse a quote for a comment or the reverse. `stripStringContent`
 * runs after it and blanks the bodies, so a name in a prompt string is a mention
 * rather than a caller. The two are layered, not redundant.
 *
 * @param text the file's full text.
 * @returns text of the same length with comments blanked out.
 */
/**
 * Whether a `/` at `index` opens a regular expression rather than a division.
 *
 * The scanner had no regex-literal handling, and that is not a corner case: a regex
 * containing an apostrophe -- `/^[A-Za-z][A-Za-z'\u2019-]{0,23}$/` is one this repository
 * now has -- opened a *string* at the quote, and from there the scanner copied the rest of
 * the file through as literal text. Every comment after that point counted as code, so
 * `assertRuleTable`, mentioned in one doc comment, silently acquired a caller and left the
 * orphan ledger. The ledger's denominator shrinking without an edit is the failure this
 * repository has a standing audit against.
 *
 * The rule is the usual one: a slash begins a regex where an *operand* is expected. That is
 * after an operator, an opening bracket or a comma, or after a keyword such as `return`.
 * Everywhere else -- after an identifier, a literal, `)` or `]` -- it is division.
 */
const REGEX_AFTER_KEYWORD: ReadonlySet<string> = new Set([
  'return',
  'typeof',
  'instanceof',
  'case',
  'in',
  'of',
  'delete',
  'void',
  'new',
  'do',
  'else',
  'yield',
  'await',
]);

const REGEX_AFTER_CHAR = '=([:,!&|?{};+-*%^~<>';

function regexCanStart(text: string, index: number): boolean {
  let back = index - 1;
  while (back >= 0 && /\s/.test(text[back] as string)) back -= 1;
  if (back < 0) return true;
  const ch = text[back] as string;
  if (REGEX_AFTER_CHAR.includes(ch)) return true;
  if (!/[A-Za-z]/.test(ch)) return false;
  let start = back;
  while (start >= 0 && /[A-Za-z]/.test(text[start] as string)) start -= 1;
  return REGEX_AFTER_KEYWORD.has(text.slice(start + 1, back + 1));
}

export function stripComments(text: string): string {
  const out: string[] = [];
  let index = 0;
  const length = text.length;
  while (index < length) {
    const ch = text[index]!;
    const next = text[index + 1];
    if (ch === '/' && next === '/') {
      while (index < length && text[index] !== '\n') {
        out.push(' ');
        index += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out.push('  ');
      index += 2;
      while (index < length && !(text[index] === '*' && text[index + 1] === '/')) {
        // Newlines inside a block comment are preserved. Every symbol carries a
        // 1-based line that is read back out of this function's output, so
        // blanking them renumbered the file: measured on this very file, 909
        // lines were reported as 511, and `stripStringContent` — declared at 663,
        // called at 186 in the shortened grid — was classified as referenced
        // nowhere, because line 663 did not exist and the out-of-range guard
        // answered "no local reference". A line grid that differs from the file's
        // makes every line-keyed judgement a guess, including the declaration
        // span that decides which lines are allowed to count.
        out.push(text[index] === '\n' ? '\n' : ' ');
        index += 1;
      }
      // A block comment is blanked including its delimiters, so the slash that
      // would otherwise start a fresh `//` inside the replacement cannot appear.
      // A file that ends inside a comment has no closing delimiter, and emitting
      // two characters for one that is not there would lengthen the output and
      // shift every offset after it.
      if (text[index] === '*' && text[index + 1] === '/') {
        out.push('  ');
        index += 2;
      }
      continue;
    }
    if (ch === '/' && regexCanStart(text, index)) {
      // Copied verbatim, like a string literal: a regex is not a comment, and its contents are
      // real. The newline guard matters more than it looks -- a slash this heuristic got wrong
      // must cost one line, not the rest of the file.
      out.push(ch);
      index += 1;
      let inClass = false;
      while (index < length) {
        const inner = text[index] as string;
        if (inner === '\\') {
          out.push(inner, text[index + 1] ?? '');
          index += 2;
          continue;
        }
        if (inner === '\n') break;
        out.push(inner);
        index += 1;
        if (inner === '[') inClass = true;
        else if (inner === ']') inClass = false;
        else if (inner === '/' && !inClass) break;
      }
      while (index < length && /[a-z]/i.test(text[index] as string)) {
        out.push(text[index] as string);
        index += 1;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      out.push(ch);
      index += 1;
      while (index < length) {
        const inner = text[index]!;
        if (inner === '\\') {
          out.push(inner, text[index + 1] ?? '');
          index += 2;
          continue;
        }
        out.push(inner);
        index += 1;
        if (inner === ch) break;
      }
      continue;
    }
    out.push(ch);
    index += 1;
  }
  return out.join('');
}

/**
 * Replaces the body of every string literal with spaces, keeping `${...}` code.
 *
 * `stripComments` leaves string literals intact on purpose, and for its own job
 * that is right: keeping them is what stops `'a // b'` from opening a comment and
 * an apostrophe in a comment from opening a string. But a string body is not a
 * reference, and counting it as one produces false **negatives** — the direction
 * that hides a finding behind a clean run. Two measurements, both from this
 * repository:
 *
 * - `tools/competitor-ledger.mjs` prints the sentence "Comparability is a
 *   five-tuple…". `cortex-eval` exports a type called `Comparability` that no
 *   source file imports. The census read that printed sentence as a caller,
 *   retired the type from the orphan ledger, and moved the population from 396 to
 *   395 without a single line of code changing. The ledger shrank because
 *   somebody wrote a sentence, which is the failure the standing audit against a
 *   silently shrinking denominator exists to catch.
 * - Six names lose their last apparent caller when strings stop counting:
 *   `Comparability` itself, plus `covers`, `unrun`, `Arm`, `Ablation` and
 *   `TransformersEmbedding` — English words and short type names that appear in
 *   prose the code prints. Not one of them is referenced by any expression.
 *
 * ## Why substitutions survive
 *
 * A template literal is two different things at once. `` `t-${hashText(turn)}` ``
 * is a string whose *body* is `t-` and whose *substitution* is a call to
 * `hashText`. Blanking the whole literal would report that heavily-used helper as
 * dead, and a census that reports live code as dead is one its readers stop
 * believing. So the scanner tracks template substitution braces and copies the
 * code inside them through verbatim, recursing for nested literals and nested
 * templates. `${` is a reference site; the characters before it are not.
 *
 * ## What it deliberately does not do
 *
 * A symbol reached only through a computed property (`table['parseTags']`) is
 * reported as having no caller. That is a false positive and it is accepted
 * knowingly: a name built as data cannot be found by reading, and pretending
 * otherwise would mean counting every string again — which is the defect above.
 * No such access exists in this repository today; if one appears, the ledger is
 * where it is recorded.
 *
 * @param text the file's text, with comments either present or already blanked.
 * @returns text of the same length with string bodies blanked out.
 */
export function stripStringContent(text: string): string {
  // `split('')` rather than `[...text]`: the spread iterates code points, so an
  // astral character would occupy one slot where the file has two UTF-16 units and
  // every index after it would address the wrong character. The rest of the census
  // counts offsets in UTF-16 units, and this function's contract is to keep them.
  const out = text.split('');
  const length = text.length;
  const blankAt = (at: number): void => {
    // Newlines are preserved so that a caller reading line-by-line still sees the
    // original line structure; blanking them would merge two lines into one and
    // let a pattern match across the join.
    if (at < length && out[at] !== '\n') out[at] = ' ';
  };
  let index = 0;

  /** Consumes a quoted literal, leaving its delimiters and blanking its body. */
  function skipQuoted(quote: string): void {
    index += 1;
    while (index < length) {
      const ch = text[index] as string;
      if (ch === '\\') {
        blankAt(index);
        blankAt(index + 1);
        index += 2;
        continue;
      }
      if (ch === quote) {
        index += 1;
        return;
      }
      blankAt(index);
      index += 1;
    }
  }

  /**
   * Consumes code, blanking any literal it meets. With `stopAtBrace`, returns at
   * the `}` that closes the substitution this frame was entered for.
   */
  function skipCode(stopAtBrace: boolean): void {
    let depth = 0;
    while (index < length) {
      const ch = text[index] as string;
      if (ch === "'" || ch === '"') {
        skipQuoted(ch);
        continue;
      }
      if (ch === '`') {
        skipTemplate();
        continue;
      }
      if (ch === '/' && regexCanStart(text, index)) {
        // A regex is not a string: `/'/` must not open a literal, or every
        // character after it reads as string body and the file's later code
        // disappears from the census.
        index += 1;
        let inClass = false;
        while (index < length) {
          const inner = text[index] as string;
          if (inner === '\\') {
            index += 2;
            continue;
          }
          if (inner === '\n') break;
          index += 1;
          if (inner === '[') inClass = true;
          else if (inner === ']') inClass = false;
          else if (inner === '/' && !inClass) break;
        }
        continue;
      }
      if (stopAtBrace) {
        if (ch === '{') depth += 1;
        else if (ch === '}') {
          if (depth === 0) {
            index += 1;
            return;
          }
          depth -= 1;
        }
      }
      index += 1;
    }
  }

  /** Consumes a template literal: blank chunks, keep `${...}` substitutions. */
  function skipTemplate(): void {
    index += 1;
    while (index < length) {
      const ch = text[index] as string;
      if (ch === '\\') {
        blankAt(index);
        blankAt(index + 1);
        index += 2;
        continue;
      }
      if (ch === '`') {
        index += 1;
        return;
      }
      if (ch === '$' && text[index + 1] === '{') {
        index += 2;
        skipCode(true);
        continue;
      }
      blankAt(index);
      index += 1;
    }
  }

  skipCode(false);
  return out.join('');
}

/**
 * Assembles the report from a flat symbol list and file texts.
 *
 * The census is **repository-wide, not per-package**. This matters more than it
 * looks: `cortex-core` exports `BruteForceVectorIndex`, and the only production
 * caller is `cortex-eval`, which imports it across the workspace boundary via
 * `@agentix-e/cortex-core`. A per-package census cannot see that import and
 * reports the class as an orphan. Measured on this repository, scoping the
 * caller search to the declaring package yields 314 orphans out of 435 exports;
 * searching the whole repository yields 196, a difference of 118 that are all
 * cross-package uses. A gate that was 27% false positives would be turned off
 * within a week, so the wide scope is the only defensible one.
 *
 * The trade-off accepted: a symbol exported for a consumer outside this
 * repository (a published package's public API) will read as an orphan. This
 * repository is `private` and publishes nothing, so no such consumer exists
 * today; if one ever does, the baseline is where that is recorded.
 *
 * Sorting is explicit and total so the report is byte-identical across runs and
 * across filesystems, which is what lets it be committed and diffed. Packages
 * and their entries are emitted in the order given, so the caller controls it.
 *
 * @param packageName the workspace package the symbols belong to.
 * @param files every source file in the repository, with its text. Files from
 *   other packages are legitimately callers, so the whole repo is passed.
 */
export function censusPackage(
  packageName: string,
  files: readonly { readonly path: string; readonly text: string }[],
): PackageCensus {
  const own = files.filter(
    (file) => isSourceFile(file.path) && packageOf(file.path) === packageName,
  );
  const symbols = own.flatMap((file) => extractExportedSymbols(file.text, file.path));
  const entries = countCallers(symbols, files);
  return { packageName, entries };
}

/**
 * The workspace package a repository-relative path belongs to.
 *
 * `packages/cortex-core/src/x.ts` -> `cortex-core`. Returns the empty string for
 * a path outside `packages/`, which no source file is, so an unexpected layout
 * attributes to no package rather than silently to the first one.
 *
 * @param path repository-relative path with forward slashes.
 */
export function packageOf(path: string): string {
  const match = /^packages\/([^/]+)\//.exec(path);
  return match?.[1] ?? '';
}

/**
 * Rolls several package censuses into one report.
 *
 * The two orphan classes are counted here rather than derived later so that the
 * equation `referencedLocallyCount + unreferencedCount === orphanCount` is a
 * property of the report object, asserted in one place, instead of a claim three
 * consumers each recompute and one of them gets wrong.
 *
 * @param packages the per-package results.
 */
export function buildCensusReport(packages: readonly PackageCensus[]): CensusReport {
  const totalSymbols = packages.reduce((sum, pkg) => sum + pkg.entries.length, 0);
  const orphans = packages.flatMap((pkg) => pkg.entries.filter((entry) => entry.callerCount === 0));
  const referencedLocallyCount = orphans.filter((entry) => entry.referencedLocally === true).length;
  // Disjoint from `orphans` by construction: these have a caller, it is just not
  // one the product ships. Computed from the partitioned list rather than from
  // `callers`, so an entry assembled by hand without the partition reads as
  // product -- the direction that does not invent a breach.
  const instrumentOnly = packages.flatMap((pkg) =>
    pkg.entries.filter(
      (entry) => entry.callerCount > 0 && (entry.productCallers?.length ?? 1) === 0,
    ),
  );
  // Same set, narrowed to the declarations a customer installs. See the field's
  // docblock for why the two numbers must not be reported as one.
  const productInstrumentOnly = instrumentOnly.filter(
    (entry) => !isInstrumentFile(entry.symbol.file),
  );
  return {
    packages,
    totalSymbols,
    orphanCount: orphans.length,
    referencedLocallyCount,
    // Everything not positively classified as locally referenced counts as
    // unreferenced. An entry with the flag absent is unclassified, and reading
    // an unknown as "fine" is how debt goes unreported.
    unreferencedCount: orphans.length - referencedLocallyCount,
    instrumentOnlyCount: instrumentOnly.length,
    productInstrumentOnlyCount: productInstrumentOnly.length,
  };
}

/** Renders one entry as `package: name (file:line)`, the census's unit of debt. */
function describeEntry(packageName: string, entry: SymbolCensusEntry): string {
  return `${packageName}: ${entry.symbol.name} (${entry.symbol.file}:${entry.symbol.line})`;
}

/** The orphans of one class, as sorted `name (file:line)` strings. */
function listOrphansMatching(
  report: CensusReport,
  matches: (entry: SymbolCensusEntry) => boolean,
): readonly string[] {
  return report.packages
    .flatMap((pkg) =>
      pkg.entries
        .filter((entry) => entry.callerCount === 0 && matches(entry))
        .map((entry) => describeEntry(pkg.packageName, entry)),
    )
    .sort();
}

/**
 * Lists the orphans in a report, as `name (file:line)` strings, sorted.
 *
 * This is the human-facing unit of a census: the set of names that could be
 * deleted without touching any production code path.
 *
 * It deliberately returns both classes together. The total is the number the
 * gate reconciles against the baseline, and splitting it here would change what
 * every existing consumer sees. Use `listReferencedLocally` and
 * `listUnreferenced` to read the two classes apart.
 *
 * @param report the census to inspect.
 */
export function listOrphans(report: CensusReport): readonly string[] {
  return listOrphansMatching(report, () => true);
}

/**
 * Lists the orphans that are still used inside their own declaring file.
 *
 * Each one is an unnecessary `export` keyword rather than dead code: the symbol
 * has a live call site, it just has no caller outside the file that declares it.
 *
 * @param report the census to inspect.
 */
export function listReferencedLocally(report: CensusReport): readonly string[] {
  return listOrphansMatching(report, (entry) => entry.referencedLocally === true);
}

/**
 * Lists the orphans that nothing refers to anywhere — not another file, not
 * their own file outside their declaration. These are the dead-code candidates,
 * and the only entries in a census that justify deletion.
 *
 * @param report the census to inspect.
 */
export function listUnreferenced(report: CensusReport): readonly string[] {
  return listOrphansMatching(report, (entry) => entry.referencedLocally !== true);
}
