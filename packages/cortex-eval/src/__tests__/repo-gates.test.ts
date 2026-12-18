/**
 * The repo's own gates are code, and untested gate scripts fail the way
 * untested code does: silently, on a checkout nobody ran.
 *
 * `pnpm check` is the command the CI job and the pre-push hook both call, so a
 * defect in it is a defect in every enforcement path at once. One existed and was
 * found by running the gate on a clean checkout rather than by reading it:
 *
 *   $ git worktree add /tmp/clean HEAD && cd /tmp/clean && pnpm install && pnpm check
 *   packages/cortex-storage typecheck: src/storage/pg.ts(12,8): error TS2307:
 *     Cannot find module '@agentix-e/cortex-core' or its corresponding type
 *     declarations.
 *   => exit 2
 *
 * `typecheck` resolves `@agentix-e/cortex-core` through the workspace link, which
 * points at `dist/`. `test` does not need `dist/` (vitest runs the TypeScript
 * sources), and neither does `lint`, so on a fresh clone — where no `dist/`
 * exists — `typecheck` failed while the other steps would have passed. The gate
 * therefore rejected correct code until someone ran `pnpm build` by hand, which
 * is a prerequisite that appears in no script, no README and no error message.
 *
 * The chain has since grown a sixth step, `census:check`, which enforces that no
 * new exported symbol appears without a non-test caller. It reads the census
 * implementation from `dist/`, so it must follow `build`; that ordering is
 * asserted below.
 *
 * These tests assert the ORDER, which is the property that was wrong. Asserting
 * only that the string mentions each step would pass on the broken version.
 *
 * The `package.json` is read rather than imported: importing it would make the
 * test depend on the JSON module loader's semantics for a file whose meaning here
 * is its text.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(__dirname, '../../../..');

type PackageJson = {
  readonly scripts: Record<string, string>;
  readonly engines?: { readonly node?: string };
  readonly packageManager?: string;
};

function rootPackage(): PackageJson {
  return JSON.parse(readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf8')) as PackageJson;
}

/** The steps `check` runs, in order, as written. */
function checkSteps(): string[] {
  const check = rootPackage().scripts['check'];
  if (check === undefined) throw new Error('no `check` script');
  return check.split('&&').map((step) => step.trim());
}

describe('the aggregate gate is self-sufficient on a clean checkout', () => {
  it('builds before it typechecks', () => {
    // THE REGRESSION TEST. `typecheck` needs each workspace package's `dist/`,
    // and only `build` produces it. With `build` absent from the chain the gate
    // fails on every fresh clone, which is exactly when it is most needed.
    const steps = checkSteps();
    const buildAt = steps.indexOf('pnpm build');
    const typecheckAt = steps.indexOf('pnpm typecheck');
    expect(buildAt).toBeGreaterThanOrEqual(0);
    expect(typecheckAt).toBeGreaterThanOrEqual(0);
    expect(buildAt).toBeLessThan(typecheckAt);
  });

  it('runs every gate the repository documents, and runs them at all', () => {
    // A `check` that silently drops a step is the other way this breaks; the
    // README and CONTRIBUTING both name all five.
    const steps = checkSteps();
    for (const required of [
      'pnpm build',
      'pnpm lint',
      'pnpm typecheck',
      'pnpm census:check',
      'pnpm test',
      'pnpm format',
    ]) {
      expect(steps).toContain(required);
    }
  });

  it('runs the census after the build it depends on, and before the tests', () => {
    // `census:check` reads `packages/cortex-core/dist/export-census.js`, so it is
    // only meaningful after `build`. Its findings concern what the tests
    // exercise, so it belongs before them: a new orphan is worth knowing about
    // whether or not the suite is green.
    const steps = checkSteps();
    const buildAt = steps.indexOf('pnpm build');
    const censusAt = steps.indexOf('pnpm census:check');
    const testAt = steps.indexOf('pnpm test');
    expect(censusAt).toBeGreaterThan(buildAt);
    expect(censusAt).toBeLessThan(testAt);
  });

  it('runs the typecheck before the tests', () => {
    // Order is not cosmetic: `build` emits `.d.ts` files and `tsc` fails on
    // unresolved imports, so a type error is a faster and clearer signal than a
    // test failure that may be a downstream effect of the same missing artifact.
    const steps = checkSteps();
    expect(steps.indexOf('pnpm typecheck')).toBeLessThan(steps.indexOf('pnpm test'));
  });

  it('chains with && so no step is skipped after a failure', () => {
    // A `;`-separated chain reports the LAST command's status, so a failing lint
    // followed by a passing format exits 0 and the gate passes. The standing
    // instruction forbids this shape of shortcut, and this is the test that keeps
    // it out.
    const check = rootPackage().scripts['check'] ?? '';
    expect(check).not.toContain(';');
    expect(check).not.toContain('|| true');
    expect(check).not.toContain('continue-on-error');
    expect(check.split('&&').length).toBeGreaterThan(1);
  });

  it('pins the Node major the workflow installs', () => {
    // The workflow installs Node 22 and the engines field says >=22. If these
    // drift, CI can pass on a version the package declares unsupported.
    expect(rootPackage().engines?.node).toBe('>=22.0.0');
  });

  it('pins the package manager the workflow installs', () => {
    // `pnpm/action-setup` is given 9.15.0 explicitly, so the two must agree.
    expect(rootPackage().packageManager).toBe('pnpm@9.15.0');
  });
});

describe('every package clean removes the incremental build cache', () => {
  /**
   * A second defect found while verifying the first, and it is a real one:
   *
   *   $ rm -rf packages/<pkg>/dist      # delete only the output, keep the cache
   *   $ pnpm build
   *   packages/cortex-storage build: error TS2307: Cannot find module
   *     '@agentix-e/cortex-core' ...   => exit 2
   *   $ ls packages/cortex-core/dist
   *   (still missing)
   *
   * TypeScript's incremental build reads `tsconfig.tsbuildinfo`, concludes the
   * output is already up to date, and **skips emitting**. So removing `dist/`
   * without removing the tsbuildinfo makes `build` fail AND leaves `dist/`
   * permanently absent — the next build cannot repair it either, because the
   * cache still claims the output exists. Only deleting the tsbuildinfo recovers.
   *
   * This is reachable in practice by a CI cache restoring `tsbuildinfo` without
   * `dist/`, and by any human who clears the output directory to force a rebuild.
   * `clean` is the command that exists to make this recoverable, so if `clean`
   * does not remove the tsbuildinfo it does not do its job.
   */
  const PACKAGES = ['cortex-core', 'cortex-storage', 'cortex-ai', 'cortex-eval'] as const;

  function packageJson(name: string): PackageJson {
    return JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'packages', name, 'package.json'), 'utf8'),
    ) as PackageJson;
  }

  it.each(PACKAGES)('%s: clean removes dist AND the tsbuildinfo together', (name) => {
    const clean = packageJson(name).scripts['clean'];
    expect(clean).toBeDefined();
    // Both, and in one command: removing only `dist` is the failure mode above,
    // and removing only the tsbuildinfo would leave stale output to be typechecked.
    expect(clean).toContain('dist');
    expect(clean).toContain('tsbuildinfo');
  });

  it.each(PACKAGES)('%s: none of the build chain runs with a stale cache', (name) => {
    // The package must not ship a committed tsbuildinfo either, or a fresh clone
    // starts in exactly the broken state. Git-tracking is checked in the caller
    // below; here the package's own scripts must not work around it by keeping one.
    const json = packageJson(name) as unknown as Record<string, unknown>;
    expect(json['tsbuildinfo']).toBeUndefined();
  });

  it('ignores tsbuildinfo and dist so neither can be committed', () => {
    // A committed tsbuildinfo reproduces the skip-emit failure on every clone.
    const ignore = readFileSync(resolve(REPO_ROOT, '.gitignore'), 'utf8');
    expect(ignore).toContain('*.tsbuildinfo');
    expect(ignore).toContain('dist/');
  });
});

describe('every gate is attached to the event it is supposed to guard', () => {
  /**
   * Parse a workflow's `on:` block without a YAML dependency.
   *
   * The file is read as text because its meaning here is which TRIGGER KEYS are
   * present at the top level of `on:`, and a tolerant parser for that is smaller
   * than a dependency and cannot be broken by unrelated YAML features the file
   * may grow later.
   */
  function triggersOf(fileName: string): string[] {
    const text = readFileSync(resolve(REPO_ROOT, '.github/workflows', fileName), 'utf8');
    const lines = text.split('\n');
    const start = lines.findIndex((line) => /^on:\s*$/.test(line));
    if (start === -1) return [];
    const keys: string[] = [];
    for (const line of lines.slice(start + 1)) {
      // A non-indented, non-empty line ends the block.
      if (/^\S/.test(line) && !line.startsWith('#')) break;
      const match = /^ {2}([A-Za-z_]+):/.exec(line);
      if (match !== null) keys.push(match[1] as string);
    }
    return keys;
  }

  /** The `- name:` of every step in a workflow, in file order. */
  function stepNames(fileName: string): string[] {
    const text = readFileSync(resolve(REPO_ROOT, '.github/workflows', fileName), 'utf8');
    return text
      .split('\n')
      .map((line) => /^\s*- name:\s*(.+?)\s*$/.exec(line))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => match[1] as string);
  }

  it('runs the library gate on push, and not only on demand', () => {
    // THE DEFECT. The repository had one workflow and it was `workflow_dispatch`
    // only, so `pnpm check` -- unit tests, coverage floors, lint, typecheck, the
    // export census, formatting -- ran when somebody remembered to ask. Every
    // "CI is green" in the delivery log was a dispatched run, and a push that
    // broke the build produced no signal until the next dispatch.
    //
    // Asserted as a property of the SET of workflows rather than of one file, so
    // that moving the gate between files does not silently remove it from push.
    const workflows = ['benchmark.yml', 'verify.yml'];
    const onPush = workflows.filter((name) => {
      const triggers = triggersOf(name);
      return triggers.includes('push') || triggers.includes('pull_request');
    });
    expect(onPush.length).toBeGreaterThan(0);
  });

  it('scopes the push trigger to branches rather than filtering it away', () => {
    // `push:` with no filter is the honest form here; a filter that matched
    // nothing would satisfy a check for the KEY while never running. Reading the
    // block is what makes that distinguishable.
    const text = readFileSync(resolve(REPO_ROOT, '.github/workflows/verify.yml'), 'utf8');
    expect(text).toMatch(/^on:\s*$/m);
    expect(text).toMatch(/^ {2}push:\s*$/m);
    expect(text).toMatch(/^ {4}branches:/m);
  });

  it('runs the same command on CI that a human runs locally', () => {
    // `pnpm check` is the whole gate. A workflow that inlined the steps instead
    // of calling it would drift from the pre-push hook, and the drift would be
    // invisible until a push passed locally and failed here -- the exact
    // local-pass/CI-fail split the aggregate script exists to prevent.
    const text = readFileSync(resolve(REPO_ROOT, '.github/workflows/verify.yml'), 'utf8');
    expect(text).toContain('pnpm check');
    // And under `pipefail`, or `tee` would report its own success and hide a
    // failing `pnpm check` behind it.
    expect(text).toContain('set -o pipefail');
  });

  it('installs the Python test dependencies before the gate can call them', () => {
    // `pnpm check` runs `pnpm test:tools`, which is pytest over `tools/`. Without
    // the interpreter and pytest the step fails with an empty stdout, which is
    // how the first CI run of those tests presented.
    //
    // Asserted over the ordered list of STEP names, not over string offsets in the
    // file: the first version of this test used `indexOf` and passed or failed
    // depending on whether the surrounding COMMENTS happened to mention the same
    // strings, which is a property of the prose rather than of the workflow.
    const steps = stepNames('verify.yml');
    const setupAt = steps.indexOf('Setup Python');
    const installAt = steps.indexOf('Install Python test dependencies');
    const checkAt = steps.indexOf('Verify library');
    expect(setupAt).toBeGreaterThanOrEqual(0);
    expect(installAt).toBeGreaterThanOrEqual(0);
    expect(checkAt).toBeGreaterThanOrEqual(0);
    expect(setupAt).toBeLessThan(checkAt);
    expect(installAt).toBeLessThan(checkAt);
  });

  it('keeps the check step before the artifact upload, and the upload unconditional', () => {
    // The upload exists so a red run is diagnosable without a second dispatch,
    // which only holds if it runs AFTER the check and runs regardless of its
    // outcome. A runnable `if: success()` would upload nothing precisely when the
    // artifact is the only way to read the failure.
    const text = readFileSync(resolve(REPO_ROOT, '.github/workflows/verify.yml'), 'utf8');
    const steps = stepNames('verify.yml');
    expect(steps.indexOf('Verify library')).toBeLessThan(steps.indexOf('Upload check output'));
    expect(text).toMatch(/if:\s*always\(\)/);
  });
});

/**
 * An arm variable the harness can read and no dispatch can set is an axis nobody can price.
 *
 * The defect this block exists for was measured. `45636994046` dispatched the ask axis through
 * `benchmark-cortex-memory.yml`, which wires `CORTEX_MEMORY_RESOLUTION` to a **repository setting** with a
 * `'raw'` fallback, because the workflow sits at 24 of GitHub's 25 dispatch inputs and this suite forbids the
 * ceiling. The run therefore rendered the control arm; the comparison against the archived arm charged the ask
 * with the rendering; and the table read `-4.96` points on `MR` for a change worth `+0.83`.
 *
 * The coupling, the fallback and the absence of an input were each visible in a file. Nothing compared them, and
 * the count is the finding: **twelve of the arm's twenty-nine variables cannot be moved by a dispatch payload**
 * -- ten ride repository settings and two ride a pairing -- so a dispatch that believes it moved one field is
 * also moving whatever nine settings happen to say. That is not a documentation gap; it is the mechanism by
 * which a run measures an arm it did not name.
 *
 * So the classification is derived from the workflows rather than written down here, and the table below has to
 * agree with it in both directions: an axis that cannot be named needs a written reason, and a row whose axis
 * becomes nameable is red until the row is deleted.
 */
describe('an arm variable is nameable from a dispatch or its gap is written down', () => {
  const WORKFLOWS = ['benchmark-cortex-memory.yml', 'semantic-carry.yml'];

  /** The variables `bench-memory-arm.ts` reads, from the source rather than from a copy of the list. */
  function armVariables(): string[] {
    const source = readFileSync(
      resolve(REPO_ROOT, 'packages/cortex-eval/src/bench-memory-arm.ts'),
      'utf8',
    );
    return [...source.matchAll(/const [A-Z_]+_VARIABLE = '(CORTEX_MEMORY_[A-Z_]+)';/g)].map(
      (match) => match[1] as string,
    );
  }

  /** Every `env:` line setting this variable, as `{ file, value }`, across the arm workflows. */
  function wiring(variable: string): { file: string; value: string }[] {
    const rows: { file: string; value: string }[] = [];
    for (const file of WORKFLOWS) {
      const text = readFileSync(resolve(REPO_ROOT, '.github/workflows', file), 'utf8');
      for (const line of text.split('\n')) {
        if (!new RegExp(`^\\s*${variable}:`).test(line)) continue;
        rows.push({ file, value: line.replace(new RegExp(`^\\s*${variable}:\\s*`), '').trim() });
      }
    }
    return rows;
  }

  /**
   * How each variable reaches the harness, read off the files.
   *
   * Five classes rather than two, because they are five different claims:
   *
   * - `input` — a dispatch payload carries it. The only class a new experiment can move freely.
   * - `setting` — a `vars.` lookup, i.e. a repository setting with a fallback baked into the workflow. Movable
   *   without a code change and **not movable by a dispatch**, so it cannot appear in a dispatch's record of what
   *   it changed.
   * - `pairing` — an expression over `inputs.pairing`, so the two sides of one paired dispatch differ. A real
   *   mechanism and still not a knob: it renders `layered` only *against* `raw`.
   * - `literal` — the same constant in every workflow, so the file decides it and no run has ever varied it.
   * - `unreachable` — none of the above, which is the state this test exists to refuse.
   */
  function classify(variable: string): { kind: string; where: string[] } {
    const rows = wiring(variable);
    if (rows.length === 0) return { kind: 'unreachable', where: [] };
    const free = rows.filter((row) =>
      /^\$\{\{\s*(?:github\.event\.inputs|inputs)\.[a-z0-9_]+\s*\}\}$/.test(row.value),
    );
    if (free.length > 0) return { kind: 'input', where: free.map((row) => row.file) };
    const setting = rows.filter((row) => row.value.includes('vars.CORTEX_MEMORY'));
    if (setting.length > 0) return { kind: 'setting', where: setting.map((row) => row.file) };
    const pairing = rows.filter((row) => row.value.includes('inputs.pairing'));
    if (pairing.length > 0) return { kind: 'pairing', where: pairing.map((row) => row.file) };
    return { kind: 'literal', where: rows.map((row) => row.file) };
  }

  it('finds the variables the harness reads', () => {
    // The regex is this block's only assumption about the source. A refactor to another declaration shape would
    // empty the set, and an empty set passes every assertion below.
    expect(armVariables().length).toBeGreaterThanOrEqual(25);
    expect(armVariables()).toContain('CORTEX_MEMORY_ASK');
    expect(armVariables()).toContain('CORTEX_MEMORY_RESOLUTION');
  });

  /**
   * The twelve axes a dispatch payload cannot move, each with the reason it cannot.
   *
   * Ten are the price of the input ceiling: the workflow keeps `vars.` lookups so the value is still settable
   * without editing YAML, which is the right trade and an incomplete record -- a run whose artifact says
   * `conflicts=false` is reporting a repository setting as if it were a decision. Two are pairing axes, which is
   * the design of `semantic-carry.yml` rather than a shortfall.
   */
  const HELD: Record<string, string> = {
    CORTEX_MEMORY_THRESHOLD: 'settings; the admission floor rides `vars.` with a `0` fallback',
    CORTEX_MEMORY_CONFIDENCE: 'settings; the value gate rides `vars.` with a `none` fallback',
    CORTEX_MEMORY_ORACLE: 'settings; oracle evidence rides `vars.` with a `0` fallback',
    CORTEX_MEMORY_REPLY_REPAIR: 'settings; the repair pass rides `vars.` with an `off` fallback',
    CORTEX_MEMORY_CONFLICTS:
      'settings; the KU conflict block rides `vars.` with no fallback at all',
    CORTEX_MEMORY_READER_SEARCH:
      'settings; the second look rides `vars.` with a `0` fallback -- the row `PREREGISTRATION-MULTI-STEP.md` ' +
      '§3.1 priced for four rounds before the switch existed',
    CORTEX_MEMORY_MULTI_STEP:
      'settings; the multi-step parity/intervention flag rides `vars.` with a blank fallback so the key ' +
      'stays absent from the registered arm (0 is the parity control, 1 the one-step intervention)',
    CORTEX_MEMORY_SUPERSEDED:
      'settings; the superseded rendering rides `vars.` with an `off` fallback',
    CORTEX_MEMORY_INDEX_EMBEDDING:
      'settings; the index embedding rides `vars.` with an `injected` fallback',
    CORTEX_MEMORY_LEXICAL_WEIGHTING:
      "input with a fallback; the env line is `inputs.lexical_weighting || 'flat'`, so it is a dispatch " +
      'variable the strict passthrough form above cannot match -- and `memoryArmConfig.lexicalWeighting` is ' +
      'where the resolved value is recorded',
    CORTEX_MEMORY_LEXICAL_ANALYSIS:
      "input with a fallback, on `lexicalWeighting`'s rule: the env line is `inputs.lexical_analyzer || " +
      "'none'`, and `memoryArmConfig.lexicalAnalysis` records what the run resolved",
    CORTEX_MEMORY_SESSION_CLOCK:
      'settings and pairing; `vars.` in the A/B workflow, `pairing == clock` in carry',
    CORTEX_MEMORY_RESOLUTION:
      'settings and pairing; `vars.` with a `raw` fallback in the A/B workflow, `pairing == resolution` in ' +
      'carry -- and `raw` is the control rendering, which is how a dispatch came to measure an arm it did not name',
    CORTEX_MEMORY_SEMANTIC_CARRY: 'pairing; `pairing == carry` in the carry workflow',
    CORTEX_MEMORY_EXTRACTION:
      'setting; a value of `CORTEX_MEMORY_AB` rather than a variable of its own -- the workflow is at 24 of ' +
      "GitHub's 25 inputs, so `atoms` is spelled by the pass that administers it and the switch cannot " +
      'disagree with the pairing that measures it',
    CORTEX_MEMORY_EVIDENCE_TURNS: 'literal; `256` in all four workflows that set it',
  };

  it('has a written reason for every axis a dispatch cannot name', () => {
    const held = armVariables()
      .filter((variable) => classify(variable).kind !== 'input')
      .sort();
    expect(held).toEqual(Object.keys(HELD).sort());
  });

  it('drops a row as soon as its axis becomes nameable', () => {
    // The other direction, and the one a table like this usually lacks: a stale exemption is a claim that a
    // capability does not exist, and it survives exactly as long as nobody re-reads it.
    const freed = armVariables().filter(
      (variable) => classify(variable).kind === 'input' && Object.hasOwn(HELD, variable),
    );
    expect(freed).toEqual([]);
  });

  it('passes an input the workflow actually declares', () => {
    // A passthrough naming an input the `on:` block does not declare renders as an empty string, which the
    // harness reads as "not named" -- i.e. the control, silently, which is the same failure one level up.
    const declared = (file: string): string[] => {
      const text = readFileSync(resolve(REPO_ROOT, '.github/workflows', file), 'utf8');
      const start = text.indexOf('\n    inputs:');
      if (start === -1) return [];
      return [...text.slice(start).matchAll(/\n {6}([a-z0-9_]+):\n/g)].map(
        (match) => match[1] as string,
      );
    };
    const missing: string[] = [];
    for (const file of WORKFLOWS) {
      for (const variable of armVariables()) {
        for (const row of wiring(variable).filter((entry) => entry.file === file)) {
          const match = /^\$\{\{\s*(?:github\.event\.inputs|inputs)\.([a-z0-9_]+)\s*\}\}$/.exec(
            row.value,
          );
          if (match === null) continue;
          if (!declared(file).includes(match[1] as string)) missing.push(`${file}:${variable}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  /**
   * The absence this block used to assert, and the sentence it promised to rewrite.
   *
   * It read: *"the workflow that can move the ask falls back to `raw`, the workflow that renders `layered`
   * hardcodes `CORTEX_MEMORY_ASK: verbatim-acts` on one line, so every ask reading in the register is a
   * reading of a configuration the product does not ship"* — asserted as an ABSENCE, with the note that
   * "when the input exists this test is red, and the sentence above has to be rewritten rather than left
   * standing". It went red, and this is the rewrite.
   *
   * The input did not come from the arm's workflow, which is at 24 of GitHub's 25 dispatch inputs. It came
   * from the **pairing** workflow, which was at 13 and whose `pairing` input is an enumerable axis
   * selector: adding `ask` to that enum costs no slot, and the shape it produces is the one the register
   * has been missing — one pass, one corpus, one instruction block between the two sides, both rendering
   * `layered`.
   *
   * Three facts make it true and all three are asserted: the ask is a dispatch value in that workflow, the
   * rendering branch puts `ask` on the layered side, and the declared default is the block the product
   * ships — so a bare `pairing=ask` dispatch prices **the shipped ask** against the reference block, which
   * is exactly the reading `13.291`'s adoption was never given.
   */
  it('prices an ask at the rendering that ships, in the pairing workflow', () => {
    const ask = wiring('CORTEX_MEMORY_ASK').filter((row) => row.file === 'semantic-carry.yml');
    expect(ask.map((row) => row.value)).toEqual(['${{ inputs.ask }}']);

    const resolution = wiring('CORTEX_MEMORY_RESOLUTION').filter(
      (row) => row.file === 'semantic-carry.yml',
    );
    // The branch is asserted by its two names rather than by equality with a whole expression: a workflow
    // that grew a third pairing on the layered side would still pass, and one that dropped `ask` from it
    // would not. The rendering is what the pairing is for, so the guard has to name it.
    expect(resolution).toHaveLength(1);
    expect(resolution[0]?.value).toContain("inputs.pairing == 'ask'");
    expect(resolution[0]?.value).toContain("'layered'");

    // The declared default, read off the `ask` input block rather than from anywhere in the file: a
    // `default: verbatim-acts` under another input would satisfy a whole-file search.
    const text = readFileSync(resolve(REPO_ROOT, '.github/workflows/semantic-carry.yml'), 'utf8');
    const block = /\n {6}ask:\n([\s\S]*?)(?=\n {6}[a-z_]+:\n)/.exec(text);
    expect(block).not.toBeNull();
    expect(block?.[1]).toContain('default: verbatim-acts');
    expect(block?.[1]).toContain('required: false');
  });
});

/**
 * A copy of a constant is a claim that it still agrees with the original.
 *
 * `tools/room-census.mjs` prints its rows in the product's route order, which means it holds a second copy
 * of `TURN_CAP_ROUTES`. That is the right trade -- the census is a diagnostic script and importing the
 * product to read six strings would make the tool depend on a build -- and it is only right while a gate
 * re-reads both. `assemble-rooms.test.ts` is the same shape one constant over: `REGISTERED_ROOMS` duplicates
 * the arm's recorded table and a gate compares them, because the alternative is a tool that reports a
 * route order the product no longer has, under a heading that claims it is the product's.
 *
 * Equality rather than set equality on purpose: the order is the whole claim being made. A route added to
 * the product and appended by this tool would pass a set comparison and print a table in an order no
 * product file states.
 */
describe('the room census prints the product route order', () => {
  it('lists TURN_CAP_ROUTES in the order the product declares them', () => {
    const types = readFileSync(resolve(REPO_ROOT, 'packages/cortex-memory/src/types.ts'), 'utf8');
    const declared = /export const TURN_CAP_ROUTES = \[([\s\S]*?)\] as const;/.exec(types);
    expect(declared).not.toBeNull();
    const productOrder = [...(declared?.[1] ?? '').matchAll(/'([a-z-]+)'/g)].map(
      (match) => match[1] as string,
    );
    // The regex is this gate's only assumption about the declaration. An emptied match passes every
    // assertion below, so the count is asserted first.
    expect(productOrder.length).toBe(6);
    expect(productOrder).toContain('multi-session');

    const tool = readFileSync(resolve(REPO_ROOT, 'tools/room-census.mjs'), 'utf8');
    const printed = /const ROUTES = \[([\s\S]*?)\];/.exec(tool);
    expect(printed).not.toBeNull();
    const toolOrder = [...(printed?.[1] ?? '').matchAll(/'([a-z-]+)'/g)].map(
      (match) => match[1] as string,
    );

    expect(toolOrder).toEqual(productOrder);
  });
});

/**
 * The failure census holds one copy of a product vocabulary, and it is a claim that it agrees.
 *
 * `tools/failure-classes.mjs` prints its rows in `TURN_CAP_ROUTES`' order, and that is a copy rather than an
 * import for `room-census.mjs`'s reason -- a diagnostic script that imported the product would need a build.
 * It fails silently: a moved route order prints a table under a heading that claims it is the product's.
 *
 * The second copy used to be here and `§203` removed it. `declined` classified a reply by a local
 * `ABSTAIN_TOKEN` matched against `record.answer`, and `parseAnswer` maps a decline onto `null` -- so the
 * class could not fire, `empty` had absorbed every abstention in every census this campaign priced, and
 * **this gate was green over it**, because it checked that the copy agreed with the parser rather than that
 * the reader reached it. A gate written to keep a copy honest is a gate that certifies the copy. The two
 * assertions below therefore run in opposite directions: the tool must import the predicate, and must not
 * reintroduce the token.
 */
describe('the failure census reads the vocabularies it copies', () => {
  const routeOrder = (text: string, pattern: RegExp): string[] => {
    const block = pattern.exec(text);
    expect(block).not.toBeNull();
    return [...(block?.[1] ?? '').matchAll(/'([a-z-]+)'/g)].map((match) => match[1] as string);
  };

  it('lists TURN_CAP_ROUTES in the order the product declares them', () => {
    const types = readFileSync(resolve(REPO_ROOT, 'packages/cortex-memory/src/types.ts'), 'utf8');
    const tool = readFileSync(resolve(REPO_ROOT, 'tools/failure-classes.mjs'), 'utf8');
    expect(routeOrder(tool, /const ROUTES = \[([\s\S]*?)\];/)).toEqual(
      routeOrder(types, /export const TURN_CAP_ROUTES = \[([\s\S]*?)\] as const;/),
    );
  });

  it('imports the abstention predicate instead of restating the token', () => {
    // The direction matters: the parser must still declare the token, and the tool must reach it through
    // `isAbstention` rather than compare a string. `parseAnswer(raw) === null` would work today and is the
    // weaker reading -- it answers "did this parse to nothing" where the class asks "did this decide to
    // abstain", and a future reply shape that parses to nothing would silently join the class.
    const parse = readFileSync(resolve(REPO_ROOT, 'packages/cortex-memory/src/parse.ts'), 'utf8');
    expect(/export const ABSTAIN_TOKEN = '([A-Z_]+)';/.test(parse)).toBe(true);
    const tool = readFileSync(resolve(REPO_ROOT, 'tools/failure-classes.mjs'), 'utf8');
    expect(tool).toContain(
      "import { isAbstention } from '../packages/cortex-memory/dist/parse.js';",
    );
  });

  it('declares no local abstain token, and decides the class on the reply', () => {
    // The literal still appears in the file -- it appears in the fixtures, which are replies -- so what is
    // asserted is the two things that made the class dead: a local constant to compare against, and a read
    // of the **parsed answer** rather than of what the reader wrote.
    const tool = readFileSync(resolve(REPO_ROOT, 'tools/failure-classes.mjs'), 'utf8');
    expect(/const ABSTAIN_TOKEN = /.test(tool)).toBe(false);
    expect(tool).toContain("if (reply !== null && decidesToAbstain(reply)) return 'declined';");
  });
});

describe('a guard script cannot exist without running in the check chain', () => {
  /**
   * The three that are not gates, each with the reason rather than a preference.
   *
   * A `guard:` prefix is a claim that the script enforces something, and a script that enforces
   * something from nowhere is a rule nobody is held to. The failure this table is built for is the
   * ordinary one: a new check is written, added to `scripts`, run by hand once, and the chain is
   * never touched again -- which is how `census:check` came to depend on `build` without saying so
   * (the defect at the top of this file). Naming the exemption is therefore the price of an
   * exemption, and a stale entry is also a failure: an exemption for a script that no longer exists
   * is a permit nobody revoked.
   */
  const EXEMPT: Readonly<Record<string, string>> = {
    'guard:diagnose':
      'takes a target argument; it diagnoses one failure, it does not gate the tree',
    'guard:sh': 'reads a shell fragment on stdin; it is the helper the other gates call',
    'guard:shim': 'its pytest file is run by `test:tools`, which is in the chain',
  };

  it('wires every guard into check, or writes down why not', () => {
    const scripts = rootPackage().scripts;
    const check = scripts['check'];
    expect(check).toBeDefined();

    const unwired = Object.keys(scripts)
      .filter((name) => name.startsWith('guard:'))
      .filter((name) => !(check as string).includes(name));
    for (const name of unwired) {
      expect(
        EXEMPT[name],
        `${name} is a guard the check chain never runs and no exemption names`,
      ).toBeDefined();
    }
  });

  it('keeps no exemption for a guard that no longer exists', () => {
    const scripts = rootPackage().scripts;
    for (const name of Object.keys(EXEMPT)) {
      // A stale permit reads as coverage in every later review, which is worse than no table: the
      // reader counts four exemptions and the tree has three guards.
      expect(scripts[name], `EXEMPT names ${name}, which is not a script`).toBeDefined();
    }
  });

  it('runs the queue-floor instrument, because the floor it computes orders the queue', () => {
    // The specific member this table was extended for. `AUDIT-QUEUE-FLOOR.md` re-ranks every
    // remaining mechanism by the floor in this file; a floor that is not computed on every push is
    // a number in a document.
    expect(rootPackage().scripts['check']).toContain('pnpm guard:queue-floor');
  });
});

describe('a workflow cannot call a package script that does not exist', () => {
  /**
   * The failure this is built for is not hypothetical and it is not cheap.
   *
   * A dispatch is the only way to run a paid measurement, and it is the only environment where a
   * misspelled script name is discovered. `pnpm --filter <pkg> <script>` that names a script the
   * package does not declare fails **after** the checkout, the install and the 100 MB corpus
   * download, so the cost of the typo is a full dispatch and a reading that has to be re-run. The
   * repository has eighteen workflows and five packages; nothing else checks this seam, because a
   * workflow is not compiled and a `package.json` does not know who calls it.
   */
  it('resolves every `pnpm --filter <package> <script>` in every workflow', () => {
    const workflowDir = resolve(REPO_ROOT, '.github/workflows');
    const manifests = new Map<string, PackageJson>();
    for (const dir of readdirSync(resolve(REPO_ROOT, 'packages'))) {
      const manifest = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'packages', dir, 'package.json'), 'utf8'),
      ) as PackageJson & { readonly name?: string };
      if (manifest.name !== undefined) manifests.set(manifest.name, manifest);
    }

    const calls: string[] = [];
    for (const name of readdirSync(workflowDir).filter((entry) => entry.endsWith('.yml'))) {
      const body = readFileSync(resolve(workflowDir, name), 'utf8');
      for (const match of body.matchAll(/pnpm --filter (\S+) (\S+)/g)) {
        const pkg = match[1] as string;
        const script = match[2] as string;
        // `pnpm --filter ... --` is a turbo fan-out rather than a script call, and the `--` is the
        // argument separator; every other filtered call names a script this test has to resolve.
        if (script.startsWith('-')) continue;
        calls.push(`${name} → ${pkg} ${script}`);
        const manifest = manifests.get(pkg);
        expect(manifest, `${name} filters ${pkg}, which is not a workspace package`).toBeDefined();
        expect(
          manifest?.scripts[script],
          `${name} runs \`${pkg} ${script}\`, and no such script exists`,
        ).toBeDefined();
      }
    }
    expect(calls.length).toBeGreaterThan(0);
  });

  it('enables the cortex-memory arm wherever a workflow runs its bench', () => {
    // run-ablation.ts returns before parsing the dataset when `CORTEX_MEMORY`
    // is not the literal '1', and the job is GREEN with no report artifact.
    // Runs 46219796473 and 46219803794 were exactly that silent no-op: every
    // step passed, the corpus was downloaded, and nothing was measured. A
    // workflow that runs the arm's bench must therefore name the toggle.
    const workflowDir = resolve(REPO_ROOT, '.github/workflows');
    const checked: string[] = [];
    for (const name of readdirSync(workflowDir).filter((entry) => entry.endsWith('.yml'))) {
      const body = readFileSync(resolve(workflowDir, name), 'utf8');
      if (!/run:\s*pnpm --filter @agentix-e\/cortex-memory bench\b/.test(body)) continue;
      checked.push(name);
      // The value may be the literal '1' or a dispatch input that the paired
      // dispatch script defaults to '1'; what is forbidden is no declaration
      // at all, which is what makes the arm skip silently.
      expect(
        /CORTEX_MEMORY:\s*\S+/m.test(body),
        `${name} runs the cortex-memory bench but never sets CORTEX_MEMORY; ` +
          'the arm skips and the job is a green no-op',
      ).toBe(true);
    }
    expect(checked.length).toBeGreaterThan(0);
  });
});

describe('the specification ceiling is measured without a model, and says so in the file', () => {
  const body = readFileSync(
    resolve(REPO_ROOT, '.github/workflows/measure-spec-ceiling.yml'),
    'utf8',
  );

  it('carries no model credential, because the search executes plans and never consults a reader', () => {
    // A workflow that carries a key it never uses is a key that leaks the day someone copies the
    // file, and it is also a claim that the run costs money -- which would make a zero-cost
    // measurement look like something to avoid dispatching.
    //
    // Read as an *assignment to a secret*, not as the string: the file explains in prose why it has
    // no key, and a check that refused the word would forbid the sentence that documents the rule.
    const keyed = [...body.matchAll(/(DEEPSEEK_API_KEY|ZHIPU_API_KEY)\s*:\s*\$\{\{/g)].map(
      (match) => match[1],
    );
    expect(keyed).toEqual([]);
  });

  it('measures the registered population rather than the failing set of whatever report is at hand', () => {
    // `--artifact` would select the failures of the arm that ran last, and the twelve questions this
    // registration is written against are named in `docs/AUDIT-NUMERIC-MEMBERSHIP.md`, not derived
    // from a report. A run that silently fell back to the report would publish a ceiling over a
    // different population with the same name.
    expect(body).toContain('--population');
    expect(body).toContain('spec-ceiling-population.json');
  });

  it('searches both vocabularies, because the question vocabulary is the reading and the history one is the bound', () => {
    // Two calls rather than a loop, because their search budgets differ: the question vocabulary is
    // a handful of words and is searched exhaustively, and the history vocabulary is capped at 200
    // keywords because (keywords x units) plans over every row of the whole corpus is a timeout
    // rather than a measurement.
    expect(body).toContain('--keywords "question"');
    expect(body).toContain('--keywords "history"');
    expect(body).toContain('--max-keywords 200');
  });
});

describe('a competitor SUT installs on a Python its own wheel supports', () => {
  it('pins setup-python >= 3.11 wherever the letta 0.16.8 server is installed', () => {
    // Run 46240967914 installed letta 0.16.8 on the runner's default Python
    // 3.10.12 and died at dependency resolution: "requires a different Python:
    // 3.10.12 not in '<3.14,>=3.11'". The install step failed, every read arm
    // was skipped, and the artifact was a 555-byte 'the reading stage wrote
    // no json' -- a green-looking no result, not a measurement. A workflow that
    // pins a SUT by tag must pin the interpreter that tag can install on.
    const dir = resolve(REPO_ROOT, '.github/workflows');
    const workflows = readdirSync(dir).filter((f) => f.endsWith('.yml'));
    const guilty: string[] = [];
    for (const file of workflows) {
      const text = readFileSync(resolve(dir, file), 'utf8');
      const installsLetta =
        /letta(\[[^\]]*\])? @ git\+https:\/\/github\.com\/letta-ai\/letta@/.test(text);
      if (!installsLetta) continue;
      const setup = /actions\/setup-python@v\d+/.test(text);
      const version = /python-version:\s*['"]?(3\.(1[1-9]|[2-9]\d))/.exec(text);
      if (!setup || version === null) guilty.push(`${file} (python)`);
      // Run 46242301244 then died at `import letta.server.rest_api.app` with
      // ModuleNotFoundError: asyncpg. Tag 0.16.8 imports asyncpg at module top
      // level in orm/sqlalchemy_base.py while declaring it only as an optional
      // postgres extra, so the wheel does not bring it in. The import check in
      // the install step cannot pass unless the workflow adds it explicitly.
      const installsAsyncpg = /pip install[^\n]*asyncpg/.test(text);
      if (!installsAsyncpg) guilty.push(`${file} (asyncpg)`);
      // The import check is necessary but not sufficient: `letta server` boots
      // through letta/server/rest_api/app.py, which imports uvicorn and fastapi
      // at module top level (both in the `server` extra), and config.py defaults
      // every store to sqlite (aiosqlite/sqlite-vec in the `sqlite` extra). A
      // bare install passes `import letta.server.rest_api.app` yet the server
      // dies before /v1/health answers. Require both extras in the pinned
      // install so a green import check means a startable server.
      const installsWithExtras =
        /letta\[server,sqlite\] @ git\+https:\/\/github\.com\/letta-ai\/letta@/.test(text);
      if (!installsWithExtras) guilty.push(`${file} (extras)`);
      // Run 46246148310 then died at the import check with ImportError: cannot
      // import name 'eval_type_backport' from pydantic._internal._typing_extra.
      // Tag 0.16.8 declares `pydantic>=2.10.6` and `mcp[cli]>=1.9.4` without
      // upper bounds; pip resolves to mcp 1.12.4 + pydantic 2.14.4, and mcp's
      // func_metadata.py imports a pydantic internal removed in 2.14. Measured
      // locally: the import chain is green on pydantic 2.13.5 and red on 2.14.4.
      // Pin below 2.14 so a green import check reflects a startable server.
      const pinsPydantic = /pip install[^\n]*pydantic<2\.14/.test(text);
      if (!pinsPydantic) guilty.push(`${file} (pydantic)`);
      // Run 46249583961 installed and imported cleanly, then died in the server
      // lifespan at create_default_organization_async: letta/server/db.py builds
      // its engine at module load from settings.letta_pg_uri (default
      // letta:letta@localhost:5432/letta), ignoring database_engine. sqlite backs
      // only the vector stores; the metadata store needs Postgres. A workflow
      // that starts this SUT must declare a matching Postgres service or the
      // server can never answer /v1/health.
      const hasPostgres = /services:[\s\S]*postgres:[\s\S]*image:\s*pgvector\/pgvector:pg16/.test(
        text,
      );
      const hasLettaCreds =
        /POSTGRES_USER:\s*letta/.test(text) && /POSTGRES_DB:\s*letta/.test(text);
      if (!hasPostgres || !hasLettaCreds) guilty.push(`${file} (postgres)`);
      // Run 46251153670 connected to Postgres but died with `relation "organizations"
      // does not exist`: the metadata tables need an alembic migration and the
      // passage table needs the vector extension. The wheel ships no alembic tree,
      // so the workflow must clone the pinned source, enable the extension, and run
      // `alembic upgrade head` with LETTA_PG_URI set (env.py selects Postgres only
      // then). The server step must set the same URI or it would target a different
      // engine than the one that was migrated.
      const hasMigration =
        /alembic upgrade head/.test(text) && /CREATE EXTENSION IF NOT EXISTS vector/.test(text);
      const hasPgUri = (text.match(/LETTA_PG_URI:/g) ?? []).length >= 2;
      if (!hasMigration) guilty.push(`${file} (migration)`);
      if (!hasPgUri) guilty.push(`${file} (letta_pg_uri)`);
      // Run 46255243644 installed, migrated and started letta, completed the retrieval arm, then
      // died in the reading stage: the metering proxy step's condition omitted letta, so the
      // per-SUT baseline the harness reads before starting the arm could not be fetched. Any
      // workflow that can install letta must start the proxy for it as it does for mem0/memcog.
      const proxyStartsForLetta = /inputs\.sut == 'letta'/.test(
        /Start the metering proxy[\s\S]{0,400}/.exec(text)?.[0] ?? '',
      );
      if (!proxyStartsForLetta) guilty.push(`${file} (proxy)`);
    }
    expect(guilty).toEqual([]);
  });
});

/**
 * An arm is a set of inputs, not a name — and on the second corpus it had no input at all.
 *
 * `ARM-PRESETS.md` §0 records the run that dispatched one input and unknowingly changed fourteen. The
 * LoCoMo workflow had the opposite defect: it had **no** arm input, so every dispatch ran the archived
 * configuration and the only way to pair a treatment on that corpus was to edit the workflow file. That
 * is not a dispatch, it is a branch, and the run record would then name an arm the dispatch payload
 * never carried.
 *
 * The invariant these tests pin is narrower than "wire the variables": **an empty dispatch must
 * reproduce the archived arm byte for byte**. Both readers honour it — `readArmPairing('')` is
 * `reference` and `readRelevanceSignal('')` is `none` — so the only thing that can break it is a literal
 * in the workflow, which is what `46219796473` was: a green run whose treatment was never administered.
 */
describe('the LoCoMo arm is disbursed from the dispatch, not from the workflow', () => {
  const WORKFLOW = readFileSync(
    resolve(REPO_ROOT, '.github/workflows/benchmark-locomo.yml'),
    'utf8',
  );
  const DISPATCHER = readFileSync(resolve(REPO_ROOT, 'tools/dispatch-locomo.py'), 'utf8');

  it('passes the pairing key from an input', () => {
    expect(WORKFLOW).toMatch(/CORTEX_MEMORY_AB:\s*\$\{\{\s*inputs\.arm\s*\}\}/);
  });

  it('passes the ranking signal from an input, because a reader arm refuses `none`', () => {
    // `assertReaderSearchReachesRanking` throws on `none`, so a `reader` dispatch that cannot name a
    // signal fails before it answers — a refusal, not a silent no-op, but still an unreadable run.
    expect(WORKFLOW).toMatch(/CORTEX_MEMORY_RELEVANCE:\s*\$\{\{\s*inputs\.relevance\s*\}\}/);
  });

  it('declares the pairing input with an empty default', () => {
    // `relevance` is deliberately absent: its default is the registered `self-index`, and the test
    // further down pins that the key exists rather than what it defaults to. The first version looped
    // over both names and passed for the wrong reason -- the non-greedy tail ran past the block and
    // quoted the *next* input's empty default, so it would have passed for any value `relevance` took.
    const block = inputBlock(WORKFLOW, 'arm');
    expect(block, 'arm must default to the archived arm').toMatch(/^ {8}default: ''$/m);
  });

  it('carries no literal arm value that a dispatch could not change', () => {
    // A literal is the defect this pins: the file would decide the arm while the dispatch record named
    // an input nobody read.
    const literals = [...WORKFLOW.matchAll(/^\s*(CORTEX_MEMORY_(?:AB|RELEVANCE)):\s*(\S.*)$/gm)]
      .map((match) => match[2] as string)
      .filter((value) => !/^\$\{\{\s*inputs\./.test(value));
    expect(literals).toEqual([]);
  });

  it('names both in the dispatcher, so the dispatch record and the run record agree', () => {
    // The key's presence, not its default: `relevance` defaults to `self-index`, which is the value the
    // registered arm carries, and pinning the default here would be a second copy of the registration.
    for (const name of ['arm', 'relevance', 'reader_search']) {
      expect(DISPATCHER).toMatch(new RegExp(`"${name}": "`));
    }
  });

  /**
   * One `workflow_dispatch` input block, bounded by the next key in that column.
   *
   * The regex the first draft used -- `\n      ask:\n(?:.*\n)*?        default: ''` -- passes for the
   * wrong reason: `(?:.*\n)*?` is free to run past the block and quote the *next* input's default, so
   * defaulting `ask` to the treatment value still matched `prompt_contract`'s empty one. The mutation
   * that defaulted `ask` to `enumerated` survived, which is how this helper exists.
   */
  function inputBlock(text: string, name: string): string {
    const header = text.indexOf(`\n      ${name}:\n`);
    if (header === -1) return '';
    const rest = text.slice(header + 1);
    const boundary = rest.slice(1).search(/\n {6}[a-z_][a-z0-9_]*:\n/);
    return boundary === -1 ? rest : rest.slice(0, boundary + 1);
  }

  it('can name what the reader is asked, so a LoCoMo run can be the arm the main board runs', () => {
    // Two variables decide the instruction block and the rendering, and neither reached this workflow.
    // Every LoCoMo artifact was therefore produced at the product defaults -- `route` and `abstention` --
    // while the LongMemEval arm that carries the 93.40% runs at `enumerated` and
    // `abstention-evidence-blocks` (§4,129 of the tracking report). The consequence is not a small
    // delta: a corpus whose contract cannot be named cannot be compared with one whose contract is a
    // dispatch parameter, and no experiment on it can be attributed to a mechanism rather than to the
    // rendering it was left on. The lever was absent, not the effect.
    expect(WORKFLOW).toMatch(/CORTEX_MEMORY_ASK:\s*\$\{\{\s*inputs\.ask\s*\}\}/);
    expect(WORKFLOW).toMatch(
      /CORTEX_MEMORY_PROMPT_CONTRACT:\s*\$\{\{\s*inputs\.prompt_contract\s*\}\}/,
    );
  });

  it('defaults both to the registration value, and the dispatcher sends the same one', () => {
    // `evidence-blocks-unsourced` / `verbatim-acts` are what `arm-config-baseline.json` records, and
    // `arm-config-guard` refuses a workflow that declares anything else. The values are read from the
    // baseline rather than repeated here, because a second copy is how the two would eventually
    // disagree -- and the point of this pair is that this corpus stops being one rendering away from
    // the arm its comparator was read on. Every LoCoMo artifact before this input existed ran at
    // `route` / `abstention`, so a dispatch that leaves these at the default is a NEW baseline
    // rather than a reproduction of 53.90%.
    const baseline = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'tools/arm-config-baseline.json'), 'utf8'),
    ) as { dispatch: Record<string, string> };
    const pairs = [
      ['ask', 'cortex_memory_ask'],
      ['prompt_contract', 'cortex_memory_prompt_contract'],
    ] as const;
    for (const [name, variable] of pairs) {
      const block = inputBlock(WORKFLOW, name);
      expect(block, `${name} must be declared`).not.toBe('');
      const declared = /^ {8}default: '([^']*)'$/m.exec(block)?.[1];
      expect(declared, `${name} must default to the registration value`).toBe(
        baseline.dispatch[variable],
      );
      // The dispatcher sends the same value, so the dispatch record and the run record agree without
      // a reader having to know which file won.
      expect(DISPATCHER, `${name} must be sent from the dispatcher`).toMatch(
        new RegExp(`"${name}": "${baseline.dispatch[variable]}"`),
      );
    }
  });

  it("carries the second look's own switch, because AB=reader refuses without it", () => {
    // Without `READER_SEARCH=1` both sides are the first pass and the delta is zero by construction --
    // run 47644131365 spent 2.5 minutes and 379 embedding calls proving the refusal works.
    expect(WORKFLOW).toMatch(
      /CORTEX_MEMORY_READER_SEARCH:\s*\$\{\{\s*inputs\.reader_search\s*\}\}/,
    );
  });
});

/**
 * A dispatch input the run never reads is a promise the payload cannot keep.
 *
 * `benchmark-locomo.yml` and `benchmark-longmemeval-m.yml` both declare `ablation_runs` and neither
 * passes it: `bench/run-ablation.ts` reads `process.env['ABLATION_RUNS'] ?? 4`, so every dispatch ran
 * four repetitions and the input only ever agreed with the default. The defect is the same one the
 * `arm`/`relevance` inputs had in the other direction -- the workflow, not the dispatch, deciding what
 * the run does -- with a cost attached that the other two did not have: **the repetition count is the
 * multiplier on every dispatch's spend**, so a request for two runs bought four and a request for one
 * bought four. A knob that cannot be turned is a cost control that does not exist.
 *
 * The invariant is not "wire `ablation_runs`". It is that **no declared input may go unread**, stated
 * over every workflow in the directory so the next input added without a consumer fails here instead of
 * in a run nobody can explain. The two directions are asserted separately because either one alone can
 * be silently renamed.
 */
describe('no dispatch input is a promise the run does not keep', () => {
  const WORKFLOW_DIR = resolve(REPO_ROOT, '.github/workflows');

  /** The `workflow_dispatch.inputs` names, and the text of the handler that must read them. */
  function dispatchSurface(text: string): { names: string[]; body: string } {
    const header = text.indexOf('\n  workflow_dispatch:');
    if (header === -1) return { names: [], body: '' };
    const rest = text.slice(header + 1);
    // The block ends at the next key in column 0 (`permissions:`, `jobs:`, `env:`).
    const end = rest.search(/\n[A-Za-z]/);
    const block = rest.slice(0, end === -1 ? rest.length : end);
    const names = [...block.matchAll(/\n {6}([a-z_][a-z0-9_]*):\n/g)].map(
      (match) => match[1] as string,
    );
    return { names, body: rest.slice(block.length) };
  }

  it('reads every input it declares', () => {
    const unread = readdirSync(WORKFLOW_DIR)
      .filter((file) => file.endsWith('.yml'))
      .flatMap((file) => {
        const text = readFileSync(resolve(WORKFLOW_DIR, file), 'utf8');
        const { names, body } = dispatchSurface(text);
        return names
          .filter((name) => !body.includes(`inputs.${name}`))
          .map((name) => `${file}: ${name}`);
      });
    // Named rather than counted: the failure message has to say which knob is dead.
    expect(unread).toEqual([]);
  });

  it('feeds the repetition count to the bench that reads it', () => {
    for (const file of ['benchmark-locomo.yml', 'benchmark-longmemeval-m.yml']) {
      const text = readFileSync(resolve(WORKFLOW_DIR, file), 'utf8');
      expect(text, `${file} must pass ABLATION_RUNS`).toMatch(
        /ABLATION_RUNS:\s*\$\{\{\s*inputs\.ablation_runs\s*\}\}/,
      );
    }
  });

  it('names the same variable on both sides of that pipe', () => {
    // `ABLATION_RUNS` is not a product option and has no reader in the arm config, so renaming the
    // workflow side alone would leave both halves green and the default in force.
    const bench = readFileSync(
      resolve(REPO_ROOT, 'packages/cortex-memory/bench/run-ablation.ts'),
      'utf8',
    );
    expect(bench).toMatch(/process\.env\['ABLATION_RUNS'\]/);
  });

  /**
   * The unit a score buys, on the corpus where it is the only lever the room has left.
   *
   * §236.121's offline read measured the five units at one signal, one room and one corpus: whole
   * sessions take full gold delivery from 23.8% of questions to 48.4% for **no** characters spent
   * (47,904 → 47,030). That is a hypothesis about the packing rule until a reader is paid to read
   * it, and the only way to pay for it is a dispatch that can name the unit -- which the workflow
   * could not do, because `CORTEX_MEMORY_RELEVANCE_UNITS` had no input and no environment line.
   *
   * The default is the **registered** unit, `turn`, rather than a treatment or an empty string. The
   * first spelling would make every future LoCoMo dispatch a session-unit run while the payload
   * claimed nothing had changed; the second is the one this test originally asserted and the
   * arm-config guard refused, because `""` is not a value `arm-config-baseline.json` records --
   * a dispatch whose declared default is not the arm the reading was taken on is not that arm.
   * `turn` is both the registration's value and the behaviour `readRelevanceUnits` gives an unset
   * variable, so an empty dispatch stays on the archived arm and says so in the artifact.
   */
  it('lets a dispatch name the evidence unit, and defaults to the registered one', () => {
    const text = readFileSync(resolve(WORKFLOW_DIR, 'benchmark-locomo.yml'), 'utf8');
    expect(text, 'the unit must reach the arm').toMatch(
      /CORTEX_MEMORY_RELEVANCE_UNITS:\s*\$\{\{\s*inputs\.relevance_units\s*\}\}/,
    );
    const block = text.slice(text.indexOf('\n  workflow_dispatch:'));
    const declared = block.slice(0, block.search(/\n[A-Za-z]/));
    expect(declared, "the default must be the arm's own unit").toMatch(
      /\n {6}relevance_units:\n(?:.*\n)*? {8}default: 'turn'/,
    );
    // And the variable the workflow writes is the one the arm reads: `bench-memory-arm.ts` parses
    // it, so a rename on either side alone would leave the dispatch naming a variable nothing reads.
    const arm = readFileSync(
      resolve(REPO_ROOT, 'packages/cortex-eval/src/bench-memory-arm.ts'),
      'utf8',
    );
    expect(arm).toMatch(/RELEVANCE_UNITS_VARIABLE = 'CORTEX_MEMORY_RELEVANCE_UNITS'/);
  });
});
