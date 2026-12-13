/**
 * A read that is served from a governed answer or refused -- never silently upgraded to a paid probe.
 *
 * ## The failure this module is aimed at
 *
 * The cheapest correct answer to a question the product can already compute is the one it already
 * has. The expensive one is a probe: a model or a runner call made because the governed path returned
 * nothing and something upstream treated "nothing" as "try harder". That upgrade is always invisible
 * in the result -- the answer looks the same, only the bill differs -- so it cannot be caught by
 * reading outputs. It has to be caught by a signature that cannot express it.
 *
 * So `governedRead` takes a port and a question, and its refusal is total:
 *
 * | condition | refusal | what would otherwise happen |
 * | --- | --- | --- |
 * | fewer than three port functions | `unbound-port` | a read that throws halfway, or passes because the bound function happened to be the one called |
 * | the port has no answer | `no-governed-answer` | a fallback probe, per question, unbudgeted |
 * | the answer is for another question | `answer-mismatch` | a near-miss lookup returning the neighbour's value |
 * | the port rejects its own answer | `verification-failed` | an answer served with its own check skipped |
 * | the signature is blank | `unsigned` | evidence that cannot be checked by anyone downstream |
 *
 * ## Why the census is typed `0` rather than `number`
 *
 * `ReadCensus` reports the three things that cost money or wall time: runner calls, probes and timers.
 * Its fields are the literal type `0`, so a future change that increments one of them fails to
 * compile instead of shipping. That is a stronger guarantee than a test, and it is the honest way to
 * state `O-54`: the layer cannot reach a probe at all -- `tools/ontology-independence.mjs` check 1
 * forbids `fetch`, `node:`, a clock, a timer and a random source in this directory -- so a census of
 * zero is a property of the code's import closure, not a measurement taken at runtime. The runtime
 * value is still asserted, because the two fail in different places.
 *
 * ## Why the evidence signature is HMAC and not a hash of the payload with the key in front
 *
 * `sha256(key + payload)` is forgeable by length extension: given one signature an attacker can
 * compute the signature of `payload || padding || suffix` without the key. HMAC is the construction
 * that closes that, and it needs a byte-level digest -- `sha256OfBytes`, borrowed from
 * `cache/sha256.ts` rather than reimplemented, because a hash is exactly the kind of code that should
 * be borrowed and this repository already pays for a differential test against the platform.
 */

import { hexOf, sha256OfBytes, utf8Of } from '../cache/sha256.js';
import { canonicalJson } from './canonical.js';

/** An answer the product can already compute. `source` names the governed artefact it came from. */
export type GovernedAnswer = {
  readonly question: string;
  readonly value: string;
  readonly source: string;
};

/**
 * The three things a governed path must be able to do.
 *
 * `verify` is the port's own check of its own answer -- a fingerprint, a shape, a unit -- and it is
 * required rather than optional because an answer nobody checked is a probe with extra steps.
 */
export type GovernancePort = {
  readonly decide: (question: string) => GovernedAnswer | null;
  readonly verify: (answer: GovernedAnswer) => boolean;
  readonly sign: (answer: GovernedAnswer) => string;
};

/** The three fields, in the order a reader looks for them. */
export type PortField = 'decide' | 'verify' | 'sign';

const PORT_FIELDS: readonly PortField[] = Object.freeze(['decide', 'verify', 'sign']);

export type PortBinding =
  | { readonly ok: true; readonly port: GovernancePort }
  | { readonly ok: false; readonly missing: readonly PortField[] };

/**
 * Bind a candidate, or name what is missing.
 *
 * A field counts only if it is callable: a half-bound port built from JSON configuration has the
 * *shape* of a port with strings in it, and a truthiness check would accept it and then throw inside a
 * read, which is the failure that costs a whole request rather than a line of configuration.
 */
export function bindPort(candidate: unknown): PortBinding {
  if (candidate === null || typeof candidate !== 'object') {
    return { ok: false, missing: [...PORT_FIELDS] };
  }
  const record = candidate as Record<string, unknown>;
  const missing = PORT_FIELDS.filter((field) => typeof record[field] !== 'function');
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, port: candidate as GovernancePort };
}

/**
 * What a read cost.
 *
 * The literal `0` is the point: these are the three costs a governed read must not incur, and a type
 * that cannot hold another value cannot report one.
 */
export type ReadCensus = {
  readonly runnerCalls: 0;
  readonly probes: 0;
  readonly timers: 0;
};

const CENSUS: ReadCensus = Object.freeze({ runnerCalls: 0, probes: 0, timers: 0 });

export type ReadRefusal =
  'unbound-port' | 'no-governed-answer' | 'answer-mismatch' | 'verification-failed' | 'unsigned';

export type GovernedRead =
  | {
      readonly served: 'governed';
      readonly answer: GovernedAnswer;
      readonly signature: string;
      readonly census: ReadCensus;
    }
  | {
      readonly served: 'refused';
      readonly reason: ReadRefusal;
      /** The port fields that were missing, when the refusal was `unbound-port`; `[]` otherwise. */
      readonly missing: readonly PortField[];
      readonly census: ReadCensus;
    };

function refuse(reason: ReadRefusal, missing: readonly PortField[] = []): GovernedRead {
  return { served: 'refused', reason, missing, census: CENSUS };
}

/**
 * Serve a question from a governed port, or refuse.
 *
 * The order of the checks is the order in which each can make the next one's answer meaningless: is
 * the port there, does it have an answer, is the answer for this question, does it pass its own
 * check, is it signed. Returning an answer before the question check would let a mis-keyed port serve
 * a neighbour's value; returning it before the verify check would serve an answer whose own
 * fingerprint disagrees with it.
 */
export function governedRead(candidate: unknown, question: string): GovernedRead {
  const binding = bindPort(candidate);
  if (!binding.ok) return refuse('unbound-port', binding.missing);
  const answer = binding.port.decide(question);
  if (answer === null) return refuse('no-governed-answer');
  if (answer.question !== question) return refuse('answer-mismatch');
  if (!binding.port.verify(answer)) return refuse('verification-failed');
  const signature = binding.port.sign(answer);
  if (signature.trim() === '') return refuse('unsigned');
  return { served: 'governed', answer, signature, census: CENSUS };
}

/** The block size of SHA-256, in bytes. HMAC pads a shorter key to it and hashes a longer one. */
const BLOCK_BYTES = 64;

/** Concatenate two byte strings. */
function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(left.length + right.length);
  out.set(left);
  out.set(right, left.length);
  return out;
}

/** XOR a byte string with a repeated pad byte. */
function xorPad(bytes: Uint8Array, pad: number): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let index = 0; index < bytes.length; index += 1) out[index] = bytes[index]! ^ pad;
  return out;
}

/**
 * HMAC-SHA256 of a text message under a text key, lowercase hex.
 *
 * A key longer than the block size is hashed first (RFC 2104 §2): the construction is only defined
 * over a block-sized key, and skipping that step produces a signature that agrees with itself and with
 * nothing else -- so the differential test runs keys on both sides of 64 bytes.
 */
function hmacSha256Hex(keyText: string, messageText: string): string {
  const key = utf8Of(keyText);
  const padded = key.length > BLOCK_BYTES ? sha256OfBytes(key) : key;
  const block = new Uint8Array(BLOCK_BYTES);
  block.set(padded);
  const inner = sha256OfBytes(concat(xorPad(block, 0x36), utf8Of(messageText)));
  return hexOf(sha256OfBytes(concat(xorPad(block, 0x5c), inner)));
}

/**
 * Sign a payload: HMAC-SHA256 over its canonical form.
 *
 * The canonical form is not a detail of this function; it is half of what makes a signature mean
 * something. A signature over `JSON.stringify` would change when a producer reordered its keys, so
 * two hosts holding the same document would disagree about whether they hold the same document.
 */
export function signEvidence(payload: unknown, key: string): string {
  return hmacSha256Hex(key, canonicalJson(payload));
}

/**
 * Compare two hex strings without an early return.
 *
 * The comparison is over a value an attacker can choose, so a loop that stops at the first difference
 * leaks the length of the matching prefix; over enough attempts that is the signature. The cost of
 * closing it is one `xor` per character.
 */
function equalInConstantTime(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

/** Verify a payload against a signature. `false` for a wrong key, a tampered payload and a wrong length. */
export function verifyEvidence(payload: unknown, key: string, signature: string): boolean {
  return equalInConstantTime(signEvidence(payload, key), signature);
}
