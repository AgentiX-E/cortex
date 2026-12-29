/**
 * Batch upload readings: several files in one request, read through the same upload reading.
 *
 * A person with a directory of RDF or CSV files should not have to submit the form once per file
 * to learn which ones decode. `readBatch` runs `readUpload` over each upload in order and keeps
 * every per-file reading unchanged, so a refusal is still a named refusal with the file's own
 * detail and a decoded file still reports its format, chunk count and table. The batch only adds
 * what the collection knows: how many were accepted, how many refused, the total chunk count, and
 * the tenant the batch was read under.
 *
 * The cap is part of the contract, not a surprise: `MAX_BATCH_FILES` files per request and
 * `readBatch` throws when given none or more than the cap, so a caller that bypasses a route still
 * gets the same rule.
 */

import type { TreeNode } from './components.js';
import { portalTenant } from './tenant.js';
import { readUpload } from './upload.js';
import type { UploadReading } from './upload.js';

/** The most files one batch carries. */
export const MAX_BATCH_FILES = 12;

/** One file in a batch: its name and its raw bytes. */
export type BatchUpload = {
  readonly fileName: string;
  readonly bytes: Uint8Array;
};

/** One batch reading: every file's own reading plus the collection's counts. */
export type BatchReading = {
  readonly tenant: string;
  readonly files: readonly UploadReading[];
  readonly accepted: number;
  readonly refused: number;
  readonly chunks: number;
};

/**
 * Read every file in a batch, in order, through `readUpload`.
 *
 * An empty batch or one larger than {@link MAX_BATCH_FILES} is a caller mistake and throws; each
 * file's own outcome (accepted with refusals, or refused) is kept as its reading.
 */
export async function readBatch(
  uploads: readonly BatchUpload[],
  tenant?: string,
): Promise<BatchReading> {
  if (uploads.length === 0) {
    throw new Error('readBatch needs at least one file');
  }
  if (uploads.length > MAX_BATCH_FILES) {
    throw new Error(`readBatch accepts at most ${String(MAX_BATCH_FILES)} files`);
  }
  const resolvedTenant = portalTenant(tenant);
  const files: UploadReading[] = [];
  for (const upload of uploads) {
    files.push(await readUpload(upload.fileName, upload.bytes, resolvedTenant));
  }
  const frozen = Object.freeze(files);
  let accepted = 0;
  let chunks = 0;
  for (const file of frozen) {
    if (file.ok) {
      accepted += 1;
      chunks += file.chunks;
    }
  }
  return Object.freeze({
    tenant: resolvedTenant,
    files: frozen,
    accepted,
    refused: frozen.length - accepted,
    chunks,
  });
}

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

/**
 * The component view of one batch: the tenant and the collection's counts, plus one badge per
 * file named by its position and outcome. Only the tenant label, counts, format ids and the
 * closed verdict vocabulary enter the tree; file names and refusal details stay outside it.
 */
export function batchComponent(reading: BatchReading): TreeNode {
  const children: TreeNode[] = [
    metric('tenant', reading.tenant),
    metric('files', String(reading.files.length)),
    metric('accepted', String(reading.accepted)),
    metric('refused', String(reading.refused)),
    metric('chunks', String(reading.chunks)),
  ];
  reading.files.forEach((file, index) => {
    children.push({
      kind: 'badge',
      props: file.ok
        ? { text: `file ${String(index + 1)}: ${file.formatId}`, tone: 'product' }
        : { text: `file ${String(index + 1)}: refused`, tone: 'gap' },
    });
  });
  return { kind: 'panel', props: { title: 'Batch' }, children };
}
