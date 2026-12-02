# Six bugs on four seams: parsing, revival, erasure and state

**Found 2026-12-03 by three parallel read-only audits of modules never before examined** — core
`knowledge`/`domain`/`triage`, memory `aggregation`/`retrieval`, and storage `sql`/`browser`. Each
candidate was independently reproduced with an esbuild harness in a scratchpad (never against the
repo) before any code was touched; two further candidates were not fixed — a `unit.ts` marker
licensing behaviour that is a documented contract, and an `execute.ts` sum-of-no-numbers case whose
reachability through `plansFor` is not yet established. All six confirmed defects are on live
product paths, cost zero LLM/Embedding tokens, and are now fixed with RED → GREEN →
reverse-mutation evidence.

## The seam of parsing — what a token at the edge means

**Bug 1 — `reader-search.ts` stripped the number off a query.** `parseSecondLookQuery` cleaned the
model's one-line query with `/^[-*>\d.)\s]+/`. The `\d` in that character class was unconditional,
so `5k run last summer` became `k run last summer` and `2023 half marathon` became `half marathon`.
The second-look verdict feeds the second retrieval pass directly, so a billed search ran on a
mutilated query. Fixed by recognising a marker structurally — `-`, `*`, `>` or a number followed by
`.`/`)` and whitespace (`1. boots`) — and repeating it for stacked markers. `5k run` keeps its `5`;
`1. boots at Zara` still yields `boots at Zara`.

**Bug 2 — `claims.ts` published an emphatic question.** `isClaim` refused a sentence ending in `?`
with `endsWith('?')`, but `?!` and `!?` end in `!`, so "Are you coming to the party?!" passed the
gate and the card queue published a question to colleagues. Fixed by reading the whole trailing
`[!?]+` cluster: any `?` in it makes it a question; a plain `!` cluster stays an assertion. This is
the exact failure class the module's own header documents (73.6% of deferrals contain a question
mark).

## The seam of revival — evidence must not undo a verdict

**Bug 3 — `revision.ts` resurrected a refuted fact.** The agreement pass is documented as
"Support, not state change" and runs *after* supersession and declared invalidations so a declared
refutation "is never overturned". But `apply` wrote `status = statusFor(verdict)` unconditionally,
so a second fact that merely agrees with an already-invalidated one set its `persistence` back to
`confirmed` (`status: confirmed, support: 1, contradict: 1` — both counts at once). Through
`semantic-facts.ts → context/assemble.ts → assumptionPenalty`, the retired fact started answering
again. Fixed: `confirmed` adds `support` but never flips a `refuted` status; `isAnswerable` stays
false. The normal `open → confirmed` path is unchanged.

## The seam of erasure — a write that outlives its delete

**Bug 4 — `embedding-cache.ts` re-held an erased vector.** `EmbeddingMemo.forget()` deleted the
store entry, but when an embed for that text was still in flight the batch wrote the vector back on
settle, after `forget` had returned. A disclosure erasure reported success and `held()` went back
to 1 — the exact "cache is not an exception to erasure" failure the module forbids. Fixed with a
`#erased` key set: `forget` marks a key whose miss is in flight, the writeback skips marked keys,
and the marker is cleared in the flight's `finally` so a later embed may cache the text anew. The
caller still receives its vector; the store does not re-hold it.

## The seam of connection state — a flag that outlives its failure

**Bug 5 — `sql-storage.ts` left the connection permanently "in a transaction".** `#open = true`,
`await this.#ready` and `await this.#session.exec('BEGIN')` all sat *outside* the `try`, so a BEGIN
that failed (a translated storage-level failure on a zero-quota OPFS volume) skipped the `finally`
that clears the flag. Every later `put`/`del`/`transaction` was refused with `TransactionOpenError`
— "a transaction is open" when none was. Fixed by setting `#open` only after BEGIN succeeds, inside
the `try`, and by skipping ROLLBACK when no transaction opened (a ROLLBACK on a clean connection
fails too and was masking the real error behind an `AggregateError`).

**Bug 6 — `sql.ts` defined prefix in UTF-16 code units, not characters.** `kvQuery` bound
`prefix.length` into `substr(key, 1, n)`. SQLite counts Unicode characters: `substr('😀start',1,2)`
is `'😀s'`, so an emoji prefix (`.length === 2`, one character) never matched on the two SQLite
paths while pg/idb `startsWith` found the row. `pg.ts` documents the three backends as agreeing
"exactly" — they did not. Fixed by binding `[...prefix].length` (code points). A new cross-backend
parity test seeds emoji keys and asserts all three backends agree.

## Evidence and scope

Each bug has a regression test that fails on the unfixed code and a reverse mutation that fails
*only* that test: (1) restore the char-class strip; (2) restore `endsWith('?')`; (3) restore
unconditional `statusFor`; (4) restore unconditional store writeback; (5) set `#open` before BEGIN;
(6) bind `prefix.length`. All restored files were byte-identical to their GREEN versions and all
tests returned to green.

Coverage after the fixes: `reader-search.ts`, `claims.ts`, `revision.ts`, `embedding-cache.ts`,
`sql-storage.ts` and `sql.ts` are each **100/100/100/100** on statements/branches/functions/lines;
no ratchet was loosened and no debt was registered. Full `pnpm check` green across five packages.
No mocks — the pure functions were driven directly and the storage tests use the real SQLite and
pg-mem engines already in the suite.

These are correctness fixes, not accuracy results: no benchmark number, prompt byte, or published
metric changed; no export was added or removed, so the export census is untouched; no external or
internal LLM/Embedding call was made. What is claimed is narrow and checkable: the six input/output
pairs above now produce the correct output, verified independently before and after the fix.
