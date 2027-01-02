/**
 * Deterministic content digests for the proactive and session profiles.
 *
 * ## Why a digest and not the text
 *
 * Observations are deduplicated by content and echo-suppressed by content, both on the write path;
 * the spoken ledger keys on the digest of the observation that triggered a sentence. Hashing the
 * normalised text makes those three comparisons one comparison: same wording, same digest.
 *
 * The hash is the in-package synchronous SHA-256 (`cortex-core/cache/sha256.ts`) rather than
 * `node:crypto`, because this module runs in the browser as well as in Node and the package has no
 * Node built-ins by contract.
 */

import { sha256Hex } from '../cache/sha256.js';

/**
 * Collapse runs of whitespace and trim the ends. Case is preserved: "Alice" and "alice" are
 * different observations even though they may overlap the same targets.
 */
export function normalizeProactiveText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The digest of a normalised text. Same wording (modulo whitespace) yields the same digest. */
export function textDigest(text: string): string {
  return sha256Hex(normalizeProactiveText(text));
}

/**
 * The digest of a canonical JSON value. Used for identifiers derived from more than one field
 * (a session's loop id, a summary's digest), so the derivation is reproducible and does not depend
 * on non-deterministic primitives.
 */
export function proactiveDigest(value: unknown): string {
  return sha256Hex(JSON.stringify(value));
}
