/**
 * Verifiable erasure closure: the receipt says the erasure ran, and this asks the store if it agrees.
 *
 * ## The gap this closes
 *
 * `forget()` returns an `ErasureRecord` whose counts were measured while the erasure ran. That record
 * is the product's own account of its own act -- a claim by the code that did it. The named gap was
 * an **externally verifiable** half: a reading a person or an auditor can take afterwards, from the
 * stores themselves, without trusting the numbers written during the deletion. `C7`/`C8` in the test
 * suite and the census tool already measure a fixture that way; neither is something a deployment
 * can call about its own data.
 *
 * ## Two questions, answered separately
 *
 * 1. **The record.** Absent -> `not-recorded`; open (`completedAt: null`, the visible state a crash
 *    leaves) -> `incomplete`; closed -> `erased`. An open record is never reported as an erasure,
 *    because the protocol wrote it before doing the work and the only way that becomes a claim is
 *    the closing write.
 * 2. **The store now.** The session counts the fact rows still stored under the id (private and
 *    shared, so 0..2) and, when the person hands back the wording, counts occurrences of it across
 *    every row of the declared surfaces and across every eraser attached to the session.
 *
 * ## Why verification needs the wording the record deliberately does not carry
 *
 * The erasure record keeps no digest: a hash of a guessable sentence is an offline guessing oracle,
 * not a redaction (see `erasure.ts`). So the record cannot be asked "is this wording gone". The
 * person who asked for the erasure already knows the wording, and hands it back in for the check --
 * the asymmetry is the point: a holder of the record learns nothing, a holder of the memory can
 * audit it.
 *
 * ## What the wording scan reuses, and why that matters
 *
 * `erasureSurfaces()` lists the tables and `stringsIn()` harvests every string a row holds, both from
 * `cortex-core`'s erasure module -- the same list the deletion walked and the same collector that
 * decided which texts the vector cache was told about. A scanner that spelled its own table names or
 * its own field walk could fall behind the delete path and pass while a copy survived; sharing both
 * makes the check and the act unable to disagree about what a surface is or what a copy is.
 *
 * The table of records (`erasures`) is not scanned: by construction it holds the id, the reason, the
 * token and counts, and nothing of the wording (a row that held wording would be the erase defect
 * itself, not a place a scanner should expect to find it).
 *
 * One asymmetry to know when offering the wording: a row is searched by substring, so any distinctive
 * fragment of a sentence finds every copy in the tables; an eraser (memo, transcript, extraction
 * cache) is addressed by the exact text it keyed on, so a fragment can miss an entry the whole
 * sentence finds. Offering the wording as it was stored covers both; a fragment makes the row half
 * of the count strict and the eraser half blind.
 *
 * ## What `clean` claims, and what nothing here claims
 *
 * `clean` is true only when the record is closed, no fact row remains under the id, and the copy
 * count is zero whenever wording was offered. That is a statement about the stores and erasers this
 * session reaches. It says nothing about model weights, provider request logs, or a transcript the
 * caller never handed over -- and a surface the session was not given is not checked, which is
 * why a closed record whose cache was never handed to the boundary reads as `clean: false` here
 * rather than as a clean store.
 */
import { isErased, stringsIn, type ErasureRecord } from '@agentix-e/cortex-core';

/** Where the erasure record stands: the record's own answer, not the store's. */
type ErasureState = 'erased' | 'incomplete' | 'not-recorded';

/**
 * The verdict one verification returns.
 *
 * `state` comes from the receipt; `facts` and `copies` are measured now; `clean` is the single
 * boolean answer -- the record is closed, no fact row is left, and no copy was found when wording was
 * offered. `copies` is absent when no wording was offered: a structural check cannot report a count
 * of something it did not look for, and a zero there would read as "searched and found none".
 */
export type ErasureVerification = {
  readonly id: string;
  readonly state: ErasureState;
  /** Fact rows still stored under the id across the private and shared stores (0..2). */
  readonly facts: number;
  /** Occurrences of the offered wording across every surface row and attached eraser. */
  readonly copies?: number;
  readonly clean: boolean;
};

/**
 * How many times `text` occurs in the strings `value` holds, at any depth, ignoring case.
 *
 * Case-insensitive and substring-based for the reason the census counts the same way: a copy whose
 * casing or surrounding punctuation changed is still the wording a person can read, and an exact
 * match would call it gone. An empty wording is refused rather than answered, because `''` is a
 * substring of every string and a count of zero from an empty probe would be indistinguishable from
 * a clean store.
 */
export function residueOf(value: unknown, text: string): number {
  if (text.length === 0) {
    throw new TypeError(
      'erasure verification needs a non-empty wording: an empty needle is a substring of every ' +
        'row, so its count could not tell a clean store from a broken probe',
    );
  }
  const needle = text.toLowerCase();
  let hits = 0;
  for (const held of stringsIn(value)) {
    const hay = held.toLowerCase();
    for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) {
      hits += 1;
    }
  }
  return hits;
}

/**
 * Combine the receipt, the row count and the copy count into one verdict.
 *
 * Pure by construction: every input was read by the caller, so this function can be pinned to the
 * truth table without a store, and the session half cannot invent a `clean` the inputs do not
 * support.
 */
export function erasureVerificationOf(input: {
  readonly id: string;
  readonly record: ErasureRecord | undefined;
  readonly facts: number;
  readonly copies?: number;
}): ErasureVerification {
  const state: ErasureState =
    input.record === undefined ? 'not-recorded' : isErased(input.record) ? 'erased' : 'incomplete';
  const clean =
    state === 'erased' && input.facts === 0 && (input.copies === undefined || input.copies === 0);
  return {
    id: input.id,
    state,
    facts: input.facts,
    ...(input.copies === undefined ? {} : { copies: input.copies }),
    clean,
  };
}
