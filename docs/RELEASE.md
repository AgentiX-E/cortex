# Releasing

Five packages, one version, one irreversible action. This page is the runbook; the reasons live in
`.github/workflows/release.yml`'s header and in `tools/publish-metadata.mjs`'s docblock.

## What ships

| package | what a consumer gets |
| --- | --- |
| `@agentix-e/cortex-core` | the contracts and the pure algorithms: value gates, ranking, temporal arithmetic. No I/O. |
| `@agentix-e/cortex-storage` | the stores: in-memory, SQL, PostgreSQL, browser. |
| `@agentix-e/cortex-ai` | provider construction: OpenAI-compatible LLM, embeddings, rerankers, retries, token accounting. |
| `@agentix-e/cortex-memory` | `CortexMemory` -- the composition root, and the only package most consumers import. |
| `@agentix-e/cortex-eval` | the evaluation harness. Published because the numbers in this repository have to be reproducible from a package, not from a checkout. |

Each tarball contains `dist` (no tests, no declaration maps, self-contained source maps) plus the two
files a registry page needs: the root `LICENSE` the packer copies in and the package's own `README.md`.
`main`, `types` and every `exports` target resolve inside `dist`, which `guard:publish-metadata` checks --
a package that installs and cannot be imported is the one packaging failure the workspace symlinks hide
completely. Both files are asserted on the **tarball**, not on the checkout, by `guard:install`.

## The four commands that matter

```bash
pnpm build                    # `dist` is the artifact, so an empty or stale dist publishes cleanly and fails on import
pnpm guard:install            # packs, inspects the tarballs, installs them into an empty project and asks one question
pnpm guard:publish-metadata   # 13 rules x 5 packages: the fields npm reads and no test can see
pnpm -r publish --dry-run --no-git-checks --access public
```

`guard:install` refuses a tarball that ships a test file, a declaration map without a source, a map
without inline sources, a `workspace:` protocol, a missing `LICENSE` or a missing `README.md`, and it
fails if the installed package cannot answer the registered quickstart. `guard:publish-metadata` refuses a
missing `publishConfig.access`, a missing `engines.node`, a `repository.directory` that points at another
package, a `files` list that would publish `src`, an entry point outside `dist`, a version that disagrees
across packages, a missing `keywords` array, a package with no `README.md` beside its manifest, and three
more. Run them before anything else: the failures they prevent cost a publish attempt each, and one of
them -- a scoped first publish landing in a paid private scope -- succeeds while being wrong.

## The publishability signal, which has a reader now

`cortex-docs/docs/01-product-whitepaper.md` §6.18.3 defines "publishable" in three clauses: every gate passes, no
product-face criterion (`S1`/`S3`/`S4`/`C1`/`C2`/`B1`/`B2`/`M1`/`P2`) is `unrun`, and every missed aim
names an action. That verdict used to be typed into a report by hand, and the copy drifted: one update
listed `C2`/`M1`/`P1` as unrun while the matrix printed `C2` 48.7% pass and `M1` 4.3pp pass.

`node tools/release-signal.mjs` computes the verdict from `node tools/acceptance-check.mjs --json` and
exits 0 only when all three clauses hold. It prints each clause separately and names the blocker, so a
`no` is actionable:

```
release signal — publishable: YES
  clause 1  every gate passes                 PASS  29/29 gate(s) pass
  clause 2  product-face criteria have values PASS  9/9 product-face row(s) carry a value
  clause 3  every aim miss carries an action  PASS  7 aim miss(es), 0 without an on-miss sentence
```

This is a precondition for a real publish, not a substitute for one: `release.yml` still requires
`NPM_TOKEN` and a version, and the signal refuses on a stale or void product-face row rather than
treating it as zero. Today it reads `YES`. `P1` (provider portability) was revised on 2026-12-25 to a
contract-level gate — two LLM providers execute the 12-probe classifier and the one-way guard replay
with independent recomputation and zero violations — and reads `pass` from the verified two-provider
artifact (`deepseek-chat`, `glm-4.6`); a second 500-question dispatch is not required. The remaining
release action is the one this repository cannot take alone: set `NPM_TOKEN` and dispatch
`release.yml` with the chosen version.

The signal is about the matrix; the artifact is frozen separately. `tools/release-candidate.mjs`
packs the seven packages (`pnpm pack`), records each tarball's canonical content digest (per-file
SHA-256 over the sorted unpacked entries with the packed `package.json` key-sorted), file count
and unpacked byte size beside the signal, and writes the manifest to
`cortex-docs/evidence/release-candidate-0.1.0.json`; `--check` re-derives it and fails on one moved
file or a red signal. `docs/RELEASE-CANDIDATE.md` describes what that manifest freezes and what it
deliberately does not.

`pnpm typecheck` must leave `dist` as `pnpm build` wrote it. `cortex-eval`'s `typecheck` runs its own
`pnpm build` first -- a clean `tsconfig.build.json` emit, so the bench project never resolves a stale
declaration -- and then two `--noEmit` passes; every other package's `typecheck` is `--noEmit` throughout.
`pnpm check` runs `lint` and `typecheck` before `guard:install`, so a typecheck that starts emitting
through `tsconfig.json` again is caught inside the same check -- the defect that once put the compiled test
suite back into the `cortex-eval` tarball.

The scope exists on npm: the `@agentix-e` org publishes 49 packages (`timesfm-*`, `embed-code-*`,
`sqlvec-db-*`, ...) with `lambertyan` as maintainer, and none of the five `cortex-*` names is taken (each
returned `404` on 2026-12-19), so the first real publish claims them at `0.1.0`. Nothing has been
published so far.

## The workflow

```bash
gh workflow run release.yml -f dry_run=true -f version=0.1.0
```

`dry_run` defaults to **true**, and it runs the whole path -- install, build, the install smoke on the
packed tarballs, the metadata gate, the version agreement, `pnpm -r publish --dry-run` -- without
touching the registry. That is deliberate:
npm never allows a version to be reused, so a bad `0.1.0` cannot be repaired, only superseded. The dry
run is how the path gets exercised before it becomes permanent.

The real path is `-f dry_run=false` and needs one repository secret:

| secret | who grants it | what happens without it |
| --- | --- | --- |
| `NPM_TOKEN` | an npm account with publish rights on `@agentix-e` | the job stops at a step that names the secret, rather than reporting a release that did not happen |

`--provenance` is on by default on the real path and needs no secret: the workflow grants
`id-token: write`, and the attestation says which commit and which workflow produced the tarball. That
is the only claim about a release a consumer can verify without trusting the registry account.

## Why pnpm and not npm

`workspace:*` is expanded by `pnpm publish` into the concrete version and shipped **literally** by
`npm publish`. The consumer's install then fails at resolve time, in their code, for a packaging error
that is ours. The release path is pnpm for that reason alone; `release.yml` says so at the line that
runs it.

## What is not automated, on purpose

The version number. A release is a decision about what changed, and deriving it from commit messages
would produce a version nobody chose. Bump every `packages/*/package.json` together -- `one-version` is
a checked rule, because five packages at five versions make a consumer resolve two copies of
`cortex-core` -- then dispatch with `-f version=` naming the same number. The workflow refuses a
mismatch before it publishes anything.
