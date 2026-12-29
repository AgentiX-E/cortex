# The release candidate: the artifact the publishable signal is about

**Status:** frozen, round 214 (2026-12-29). One manifest per candidate:
`cortex-docs/evidence/release-candidate-0.1.0.json`, produced and checked by
`tools/release-candidate.mjs`.

## 0. One paragraph

`node tools/release-signal.mjs` answers whether this repository **may** be published: every gate
passes, the nine product-face rows carry values, every aim miss names an action. It is a statement
about the matrix and says nothing about the artifact — two trees can both be publishable and pack
to different bytes. This manifest freezes the artifact side of that yes: the seven package
versions, and for each tarball its canonical content digest, its file count and its unpacked byte
size, beside the signal it was frozen with. `--check` re-derives the same facts from the tree and
refuses on one moved file.

## 1. What is frozen

* **The candidate**: version `0.1.0` across the seven packages the repository publishes
  (`@agentix-e/cortex-core`, `-storage`, `-ai`, `-eval`, `-memory`, `-io`, `-playground`), in
  dependency order.
* **The tarballs, by content**: each package is packed with `pnpm pack` exactly as `npm publish`
  would (the packed `package.json` rewrites `workspace:*` to the concrete version), the `.tgz` is
  unpacked, and the manifest records a SHA-256 over the sorted `path\0sha256(file)` lines — with
  the packed `package.json` key-sorted first — beside the file count and the unpacked byte size.
  The `.tgz` bytes themselves are not frozen: `pnpm pack` writes the rewritten dependency keys of
  a package with several workspace dependencies in an order that varies between runs (measured on
  `cortex-memory`: two consecutive packs of the unchanged tree, 1,257,593 vs 1,257,592 bytes, the
  same 207 files, two workspace dependencies swapped). The canonical content digest is identical
  across those two packs and still changes when any file, version or dependency does.
* **The signal**: `publishable`, the three clauses and the blockers as `release-signal` printed
  them at freeze time (round 214: 31 of 31 gates pass, 9 of 9 product-face rows carry a value, 5
  aim misses each with an on-miss sentence).

## 2. What is deliberately not frozen

* **The commit id.** The repository pushes through the GitHub Git Data API, which rebuilds its own
  commit object, so a manifest naming a commit could never match the repository it lives in.
* **The date and the Node version** (`generated`, `node`). They describe the moment, not the
  artifact, and `--check` does not compare them.
* **The publish itself.** The candidate is what would be published; `NPM_TOKEN` and the version
  dispatch stay with the human step `docs/RELEASE.md` describes.

## 3. How to check, and how to re-freeze

```bash
node tools/release-candidate.mjs --check ../cortex-docs/evidence/release-candidate-0.1.0.json
node tools/release-candidate.mjs --self-test
node tools/release-candidate.mjs --emit ../cortex-docs/evidence/release-candidate-0.1.0.json
```

`--check` packs the tree again and compares package by package (version, files, unpacked bytes,
digest), the candidate version and the signal; it exits 0 only when the tree is the candidate and both the
frozen and the current signal are publishable, and otherwise prints one line per drift. The drift
path is also exercised by `tools/__tests__/test_release_candidate.py` together with `--self-test`
(twelve comparison assertions) and a shape check of the committed manifest.

## 4. What this does not claim

It does not claim the tarballs install or import: that is `guard:install` (`tools/install-smoke.mjs`),
which packs, installs and asks the registered quickstart on every `pnpm check`. It does not claim
the registry accepts them: `guard:publish-metadata` answers the field rules. It adds exactly the
one property neither of those states: that the bytes this round's yes was about are written down
somewhere, and that the tree still packs to them.
