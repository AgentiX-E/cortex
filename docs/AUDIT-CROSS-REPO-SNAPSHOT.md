# The run that read the wrong snapshot, and why push order was not enough

`Verify` goes red on a commit that is green everywhere else, one attempt later, with no code change between
the two attempts. That is the shape of a flake, and it was not one. The two attempts fetched two different
commits **of the other repository**, and the check is designed to fail on exactly one of them.

This document records the evidence, the reproduction, and the rule that replaces the one the previous round
wrote down — because the previous rule ("push the documents first") was already being followed and it did not
prevent this.

## 1. The two attempts, from the runner's own log

Both attempts ran `Verify library` on the same `cortex` commit. The checkout step prints `git log -1 --format=%H`
for the sibling repository, so the snapshot each attempt read is in the log rather than inferred:

| | attempt 1 | attempt 2 |
| --- | --- | --- |
| `cortex` | `11e276e7` | `11e276e7` |
| `cortex-docs` | **`ac256967`** | **`66815b76`** |
| started | 09:55:30Z | 10:10:13Z |
| result | failure (`1 failed, 3916 passed, 5 errors`) | success |

`ac256967` is the documents commit *before* the levels were moved onto the arm the product renders.
`66815b76` is the one that moved them. The code commit is identical, so nothing in the code is the variable.

## 2. What the failure actually said

The failing test runs `acceptance-check.mjs --json` as a subprocess and asserts its exit code. The checker's
own output names the cause, and it is one line:

```
1 evidence file(s) describe a configuration that is not registered
  cortex-docs/evidence/longmemeval/categories.json#configurationFingerprint reads
  "sha256:a49e6f8d47f72d972e644661c10093bfe3ff88e4059a2ff8f0fd6bb424addd55" and the registered
  configuration is "sha256:f823a493d7bd4848512b9eebc758961f872c1783df9219fe9a38d4d2fe515f5d"
  (run 48098500569, adopted by §32).
```

`a49e6f8d` is the fingerprint of the `raw` era. `f823a493` is the fingerprint the code's baseline records.
One code commit, two documents commits, two verdicts — the check is doing precisely what it was built to do:
an evidence file that describes another configuration is not compared, and not compared is a failure, not a
skip.

## 3. The reproduction, locally, with `--root`

The failure is reproducible from the documents repository alone, which is what makes it a fact rather than a
theory. Snapshot the two documents commits and point the checker at each:

```
git -C cortex-docs archive 0121f4d | tar -x -C /tmp/raceold --one-top-level=cortex-docs
git -C cortex-docs archive b6afb42 | tar -x -C /tmp/racenew --one-top-level=cortex-docs

node tools/acceptance-check.mjs --root /tmp/raceold    # exit 1, the line above
node tools/acceptance-check.mjs --root /tmp/racenew    # exit 0
```

`0121f4d` and `b6afb42` are this repository's local equivalents of the two remote commits (`ac256967`,
`66815b76`); the local history is rebuilt on push, so the SHAs differ and the content does not. Nothing else
changes: same working tree, same `dist/`, same node.

## 4. Why "push the documents first" was not enough

The previous round wrote the rule as an ordering: documents, then code, because the code push is what starts
CI and it must therefore land second. That ordering was followed, and the run still fetched `ac256967`.

The reason is that a commit created through the Git Data API carries a **committer date the caller writes**,
not the time the server moved the ref. The documents commit is stamped `2026-12-09T09:54:45Z` and the code
commit `09:54:41Z`, which reads as "documents 4 seconds earlier" — and the runner fetched the old documents
ref at `09:55:35Z`, fifty seconds later. The stamp is a claim about when the commit was authored, not about
when `refs/heads/master` began to point at it, and the two pushes were issued close enough together that the
ref update had not propagated when the runner fetched.

So the rule needs the missing step: after pushing the documents, **read the ref back** and only then push the
code. `GET /repos/AgentiX-E/cortex-docs/commits/master` returning the new SHA is the condition CI needs, and
it is a condition no timestamp can stand in for.

## 5. The fix that was considered and not taken

`actions/checkout` for the sibling repository could pin a `ref`, which would make the code commit and the
documents commit immutable together and remove the race for good. It was rejected:

- a pin means the code reads a documents snapshot chosen earlier and never notices when it moves. Today's
  failure is loud — a fingerprint mismatch with two hashes on one line. A pinned pair turns the same
  divergence into a quiet one: the check compares against a snapshot that is allowed to be old, and the
  reading it certifies is about a repository state nobody is looking at.
- the pin has to be updated in the same commit that adopts the new evidence, which is a second place to
  forget. The failure mode of forgetting is a green run over stale documents, which is worse than a red run
  over fresh ones.
- the ordering rule costs one API call per release and fails visibly. The pin costs one edit per release and
  fails invisibly.

`continue-on-error` on the job was not considered a candidate: the check is the gate, and a gate that does
not gate is the thing this campaign has spent the round refusing to write.

## 6. What the next round inherits

- The rule is now: push documents → confirm `refs/heads/master` is the new SHA → push code. Written here as
  a rule and not as a habit, because the habit was already correct and it still raced.
- A red `Verify library` whose only failing test is `test_a_piped_document_parses` is diagnosed in one call:
  print the sibling's `git log -1` from the log, compare it against the documents repository, and rerun. If
  the SHAs differ, the run predates the documents push and the code is not implicated.
- The `registry` block is the part of `acceptance-check` that turns a documents mismatch into a non-zero exit.
  That is deliberate and should stay: the alternative is a check that prints a warning about a fingerprint and
  exits 0, which is how a stale evidence file gets published with a signature on it.
