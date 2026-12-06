# The browser platform adapter destroyed another call's session, minted two when it needed one, and cut off an in-flight prompt

**Found 2026-12-02 (bugs A/B) and 2026-12-06 (bug C), by reading
`packages/cortex-ai/src/web/platform-language-model.ts` during the browser-axis product-maturity
pass.** Three concurrency defects in `PlatformLanguageModelAdapter` — the `./web` entry that runs a
language model with no provider, no key and no weights of our own. All three are real, all were
reproducing on the tree where they were found, and all are now fixed with tests that fail when the
fix is removed. Bugs A/B were fixed with a generation token; bug C replaces that bookkeeping with
lease reference-identity plus an in-flight count (see the 2026-12-06 section at the end).

## Why this adapter is product, not plumbing

`./web` is the only generation path on a device with no network and no download of ours. It is also
the entry the portability requirements (provider-agnostic, injected implementations, no native
dependencies) lean on hardest. A session here is the platform's own model session — expensive to
create, stateful, and owned by a single slot on the adapter. Two defects meant the slot could not be
trusted under concurrent use, which is the ordinary condition for an agent issuing several prompts
in one turn.

The surrounding file took care to refuse implicit downloads and to rebuild sessions when sampling
changes. It did not take care of two calls arriving at the same time. That gap is what this audit
closes.

## Bug A — a failed prompt discarded a session a concurrent call had replaced

`complete()` used to end its failure path with an unconditional `this.#discard()`:

```ts
try {
  return await session.prompt(prompt);
} catch (error) {
  this.#discard(); // discards whatever is CURRENTLY in the slot, not necessarily this call's
  throw error;
}
```

The flaw is that `session` (the one this call used) and `this.#session` (the one in the slot when the
error arrives) can be different. Sequence that reproduced it:

1. Call A acquires session 1 and begins `prompt`, which is still in flight.
2. Call B arrives with a different sampling config (`temperature`, `maxTokens`, `topK` or system
   prompt), which legitimately rebuilds the session: session 1 is destroyed, session 2 is installed.
3. A's prompt now rejects. The `catch` calls `this.#discard()`, which destroys **session 2** — the
   session B is actively using.

One call's transient error became another call's destroyed session. The symptom is a second failure
with a message that points at the wrong cause, and a session silently torn down mid-use.

**Fix.** Callers now hold a `Lease`: the session, its resolved key, and a monotonic `generation`
token. The failure path discards only if the lease it used is still the one installed:

```ts
if (this.#session === lease.session && this.#sessionKey === lease.key) {
  this.#discard();
}
```

A session that genuinely threw is still released (the next call starts clean, as before). A session
that was already replaced is left alone. The generation token also advances on every discard, so a
late failure can never mistake a newer session for its own even if the same object were reused.

## Bug B — two concurrent callers minted two sessions and leaked one

`#acquire()` awaited `availability()` and then `create()`. Both are async. Two calls issued in the
same tick therefore interleaved at the first await, both observed `#session === null`, and both
called `platform.create()`. The second one destroyed the first one's session on installation:

1. A and B both pass `availability()`.
2. Both see an empty slot; both start a create. Two platform model sessions now exist.
3. A installs session 1; B installs session 2 and destroys session 1.

One create (with its real platform-side cost and side effects) was wasted, and A held a reference to
a session that B had already destroyed. This is a classic check-then-act race, and it is made worse
here because the "act" is an expensive model session.

**Fix.** A single `#creating` promise serialises the check-then-act. Any caller that arrives while a
creation is pending awaits it first, then re-runs the session-reuse check and picks up the session
the first caller installed:

```ts
if (this.#creating !== null) {
  try {
    await this.#creating;
  } catch {
    // The owner observes its own error; this caller only needs the slot to settle.
  }
}
if (this.#session !== null && key === this.#sessionKey) {
  return { session: this.#session, key, generation: this.#generation };
}
```

The `finally` clears `#creating` unconditionally: the serialization above guarantees no second
creation can start while this one is pending, so there is exactly one owner of the slot. (An earlier
draft guarded that clear with `=== creation`; the guard was unreachable by construction and was
removed rather than propped up with a mock.)

## Tests and the two reverse mutations

Two tests were added to `packages/cortex-ai/src/__tests__/web.test.ts`, using real async
interleaving and a platform double driven by gates — no mocks of the code under test:

- **A failing prompt does not destroy a session a concurrent call has replaced it with** — A is
  held on a pending prompt, B rebuilds the session with a different temperature, A is then rejected;
  the destroy log must name only session 1, never session 2.
- **Coalesces concurrent acquires with identical options into one session** — two prompts issued in
  the same tick; `create` must be called exactly once.

RED against the unfixed tree: `expected [1, 2] to deeply equal [1]` and `expected 2 to be 1` — both
bugs reproduced, both for the right reason. GREEN after the fix: 29/29.

Two reverse mutations, each restoring one defect and confirmed to fail exactly its own test:

| mutation | test that fails | failure |
| --- | --- | --- |
| unconditional `#discard()` on failure | bug A test | `expected [1, 2] to deeply equal [1]` |
| remove the in-flight `#creating` await | bug B test | `expected 2 to be 1` |

Both mutations were reverted and GREEN re-confirmed. Coverage on the module is
**100/100/100/100** (statements / branches / functions / lines); the full `pnpm check` gate was
re-run to confirm no regression in the other four packages.

## Non-claims and scope

- This is a **correctness fix**, not an accuracy or token result. No benchmark number, prompt byte,
  or published figure changes. Nothing here claims the platform model was run — no real on-device
  model exists in this repository (see the module's own "what has not been measured").
- The fix is internal to `PlatformLanguageModelAdapter`; the public `./web` surface is unchanged, so
  no export-census entry and no barrel change are required.
- Generation tokens and the in-flight promise are bookkeeping, not a new provider coupling: the
  adapter still takes the platform object by injection and still reaches only `globalThis.LanguageModel`
  or the explicit `platform` option.
- The two bugs are independent of the retrieval-side mechanism cores (SF-AMS, HORMA, mem0 scoring).
  This pass addresses the browser-axis product surface called for by the iteration plan.

## 2026-12-06 — Bug C: rebuilding for a sampling change aborted an in-flight prompt

Re-reading the adapter during the product-maturity pass found a third defect, adjacent to bug A but
distinct from it. The generation token protected the *failure* path from destroying a replacement;
it did nothing about the *replacement* path itself. `#create()` ended with:

```ts
const session = await platform.create({ ... });
this.#session?.destroy?.(); // destroys the session being replaced — even mid-prompt
return { session, key, generation: this.#generation + 1 };
```

The real platform's `destroy()` aborts a `prompt()` still in flight on that session. Sequence that
reproduced it:

1. Call A acquires session 1 with the default sampling config and begins a prompt that is still in
   flight (a real agent issuing several prompts in one turn).
2. Call B arrives with a different `temperature` (or `maxTokens`/`topK`/system prompt) and legitimately
   rebuilds. `#create()` destroys session 1 **while A is still reading from it**.
3. A's prompt is aborted by the platform. One caller's sampling choice became another caller's
   thrown error — a lost answer with no relation to the error's apparent cause.

Bug A's generation token could not catch this: the destroy happened during a legitimate rebuild, not
during A's failure handler. A test with a platform double whose `destroy()` records the abort (matching
the real API's semantics — a fake that ignores destroy would let the bug pass green) reproduced it:
`expected [ 1 ] to deeply equal []` at the point B had completed but A was still in flight.

**Fix — lease reference-identity + deferred destroy.** The `Lease` is no longer a session plus a
generation counter; it carries `inFlight` and `retired`. A caller increments `inFlight` for the lease
it acquired and decrements it in `finally`. Displacing a lease calls `#retire`, which destroys it only
if `inFlight <= 0`; otherwise the last caller to leave destroys it in `#release`. The live slot becomes
a single `#current: Lease | null`, and identity is the object itself — a call can only retire the lease
it actually used, which subsumes what the generation token was for without a separate counter.

```ts
async complete(prompt, opts) {
  const lease = await this.#acquire(opts);
  lease.inFlight += 1;
  try {
    return await lease.session.prompt(prompt);
  } catch (error) {
    this.#retire(lease);          // only this call's lease, never a concurrent replacement
    throw error;
  } finally {
    lease.inFlight -= 1;
    this.#release(lease);          // destroy a retired lease once its last caller leaves
  }
}
```

A failed prompt is still released so the next call starts clean; a replaced session now outlives its
in-flight prompts. This is the same invariant from a different side: `destroy()` is an abort on the
real platform, so it is only ever issued when nothing is using the session.

**Tests and reverse mutations.** One test added
(*does not destroy a session whose prompt is still in flight when a concurrent call replaces it*):
A is held mid-prompt on session 1, B rebuilds with a different temperature, the destroy log and abort
flag must both stay empty until A settles, then must name only session 1. RED was
`expected [ 1 ] to deeply equal []`. GREEN 30/30. Three reverse mutations, each reverted:

| mutation | tests broken | failure shape |
| --- | --- | --- |
| inline `destroy()` back in `#acquire` (eager destroy) | 4 | in-flight session destroyed on replacement |
| drop the `inFlight <= 0` guard in `#release` | 3 | retired session destroyed while still in use |
| remove the `inFlight -= 1` in `complete`'s `finally` | 6 | count never reaches zero, sessions never retired |

Coverage on `platform-language-model.ts` remains **100/100/100/100**; the full `pnpm check` gate was
re-run. No public `./web` surface changed, so no export-census or barrel change is required. This is a
correctness fix — no benchmark number, prompt byte or published figure changes, and no on-device model
was run (the module's "what has not been measured" note still holds).
