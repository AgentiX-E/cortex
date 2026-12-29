/**
 * Shared chunk reading for the structured portal views: one upload in, the decoder's labelled
 * chunks and refusals out.
 *
 * The vocabulary and shape views both project chunk labels rather than chunk text, so they need a
 * reading that keeps the labels. `ingest` over the built-in registry is the one decoder path the
 * portal trusts; this module only maps its outcome into a small frozen record, with the same
 * caller-mistake checks `readUpload` makes.
 */

import { ingest } from '@agentix-e/cortex-io';
import type { NormalisedChunk, Refusal } from '@agentix-e/cortex-io';
import { portalTenant } from './tenant.js';
import type { UploadRefusal } from './upload.js';

/** One decoded upload as a chunk-oriented view sees it. */
export type StructuredReading =
  | {
      readonly ok: true;
      readonly tenant: string;
      readonly formatId: string;
      readonly chunks: readonly NormalisedChunk[];
      readonly refusals: readonly UploadRefusal[];
    }
  | {
      readonly ok: false;
      readonly refusals: readonly UploadRefusal[];
    };

function refusalOf(refusal: Refusal): UploadRefusal {
  return Object.freeze({ reason: refusal.reason, detail: refusal.detail });
}

/**
 * Read one uploaded file through the built-in decoders and keep its chunks.
 *
 * `operation` names the caller in the two argument errors so a blank file name or a non-byte body
 * fails with the public function's own name; a source that cannot be decoded is an outcome and
 * returns `{ok: false, refusals}`.
 */
export async function readStructured(
  operation: string,
  fileName: string,
  bytes: Uint8Array,
  workspace: string,
  tenant?: string,
): Promise<StructuredReading> {
  if (typeof fileName !== 'string' || fileName.trim() === '') {
    throw new Error(`${operation} needs a non-blank file name`);
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new Error(`${operation} needs the file bytes as a Uint8Array`);
  }
  const resolvedTenant = portalTenant(tenant);
  const outcome = await ingest(
    { uri: fileName, tenant: resolvedTenant, workspace },
    { readSource: async () => bytes },
  );
  if (!outcome.ok) {
    return Object.freeze({
      ok: false,
      refusals: Object.freeze(outcome.refusals.map(refusalOf)),
    });
  }
  return Object.freeze({
    ok: true,
    tenant: resolvedTenant,
    formatId: outcome.bundle.formatId,
    chunks: outcome.bundle.chunks,
    refusals: Object.freeze(outcome.bundle.refusals.map(refusalOf)),
  });
}
