/**
 * Physical anchors: the hash a chunk's source is known by, and the check that the chunk still is
 * what its span says it is.
 *
 * ## Why the content hash goes through `sha256Hex`
 *
 * `@agentix-e/cortex-core` exports `sha256Hex(text)` on its product barrel and keeps the byte-level
 * helper internal to its own package. Two ways out: re-export the byte helper (a change to the
 * core's public surface for one caller) or hash a lossless rendering of the bytes. The second is
 * taken: hex is injective on byte strings, so `sha256Hex(hexOf(bytes))` is a content digest of the
 * bytes and no two byte arrays share one. It costs twice the input in a temporary string, and the
 * alternative is a new export on a package whose export census is a gated ledger.
 *
 * ## Why the span check is a refusal and not an assertion
 *
 * A chunk whose `span` and `text` disagree is not a programming mistake to crash on; it is a source
 * that changed under a decoder, or a decoder that trimmed something it then claimed to have kept.
 * Either way the bundle must not carry the chunk, and the caller must be told which chunk and by how
 * many code points, because "chunk 3 is off by one" is repairable and "decode failed" is not.
 */

import { sha256Hex } from '@agentix-e/cortex-core';
import type { NormalisedChunk, PhysicalAnchor, Refusal, Span } from '../spi/contracts.js';
import { codePointLength } from '../text/codepoints.js';

/** Lowercase hex of a byte array. */
function hexOf(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

/** The content digest of a source's bytes: SHA-256 over their hex rendering. */
export function sourceHash(bytes: Uint8Array): string {
  return sha256Hex(hexOf(bytes));
}

/** Serialise a span the way an anchor carries it: `start:end`. */
function spanText(span: Span): string {
  return `${span.start}:${span.end}`;
}

/** Build the anchor a chunk is bound to. `file` is the URI the bytes were read from. */
export function anchorFor(hash: string, graph: string, span: Span, file?: string): PhysicalAnchor {
  return file === undefined
    ? { sourceHash: hash, graph, span: spanText(span) }
    : { sourceHash: hash, graph, file, span: spanText(span) };
}

/**
 * Check the one invariant every chunk must hold: its span is a non-negative range whose length is
 * the code-point length of its text.
 */
export function checkSpanText(chunk: NormalisedChunk): Refusal | undefined {
  const { start, end } = chunk.span;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) {
    return {
      reason: 'span-text-mismatch',
      detail: `chunk ${chunk.id}: span ${spanText(chunk.span)} is not a half-open range`,
    };
  }
  const length = codePointLength(chunk.text);
  if (end - start !== length) {
    return {
      reason: 'span-text-mismatch',
      detail: `chunk ${chunk.id}: span ${spanText(chunk.span)} covers ${end - start} code points, text has ${length}`,
    };
  }
  return undefined;
}
