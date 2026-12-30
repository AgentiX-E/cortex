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
 *
 * ## Batch conversion
 *
 * Reading a directory answers "which files decode"; converting it answers "what do they look like
 * as one format". `batchConvert` runs the same `convertUpload` each file would go through on its
 * own (`/convert`) and then the `cortex-io` exporter for the one requested target, so a refusal is
 * still the file's own refusal with its reason, and a file that converted to a table cannot pass as
 * a graph export: it gets an `input-kind` refusal naming both kinds. The requested target and
 * variant are checked once against the export catalog. `batchConvertComponent` is the closed
 * summary tree over the same reading.
 */

import { exportKnowledge, exportMetadata } from '@agentix-e/cortex-io';
import type { ExportFormat } from '@agentix-e/cortex-io';

import type { TreeNode } from './components.js';
import { portalTenant } from './tenant.js';
import { zipStore } from './zip.js';
import type { ArchiveEntry } from './zip.js';
import { convertUpload } from './transfer.js';
import type { ConvertRefusal } from './transfer.js';
import { readUpload } from './upload.js';
import type { UploadReading } from './upload.js';

/** The most files one batch carries. */
export const MAX_BATCH_FILES = 12;

/** One file in a batch: its name and its raw bytes. */
export type BatchUpload = {
  readonly fileName: string;
  readonly bytes: Uint8Array;
};

/** One per-file progress event emitted while a batch is read, converted or validated. */
type BatchProgressEvent = {
  readonly index: number;
  readonly total: number;
  readonly fileName: string;
  readonly phase: 'start' | 'done';
  readonly ok?: boolean;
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
  onProgress?: (event: BatchProgressEvent) => void,
): Promise<BatchReading> {
  if (uploads.length === 0) {
    throw new Error('readBatch needs at least one file');
  }
  if (uploads.length > MAX_BATCH_FILES) {
    throw new Error(`readBatch accepts at most ${String(MAX_BATCH_FILES)} files`);
  }
  const resolvedTenant = portalTenant(tenant);
  const files: UploadReading[] = [];
  for (let index = 0; index < uploads.length; index += 1) {
    const upload = uploads[index] as BatchUpload;
    const progress = { index: index + 1, total: uploads.length, fileName: upload.fileName };
    onProgress?.({ ...progress, phase: 'start' });
    const reading = await readUpload(upload.fileName, upload.bytes, resolvedTenant);
    files.push(reading);
    onProgress?.({ ...progress, phase: 'done', ok: reading.ok });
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

/** One file's outcome in a batch conversion: the exported text, or the refusals that stopped it. */
export type BatchConvertFile =
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly kind: 'graph' | 'table';
      readonly format: ExportFormat;
      readonly variant: string;
      readonly extension: string;
      readonly mediaType: string;
      readonly text: string;
      readonly bytes: number;
    }
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly ConvertRefusal[];
    };

/** One batch conversion: the requested target plus every file's own outcome and the totals. */
export type BatchConvertReading = {
  readonly tenant: string;
  readonly format: ExportFormat;
  readonly variant: string;
  readonly files: readonly BatchConvertFile[];
  readonly converted: number;
  readonly refused: number;
  readonly bytes: number;
};

/**
 * Convert every file in a batch to one export format.
 *
 * The target format and variant are resolved once against the export catalog: an unknown format, a
 * variant the format does not declare, an empty batch or a batch past {@link MAX_BATCH_FILES} is a
 * caller mistake and throws before any file is read. Each file goes through `convertUpload` and
 * then the exporter; a source the converter refuses keeps its own refusals, and a file whose
 * converted kind the target format does not accept gets one `input-kind` refusal naming both kinds.
 */
export async function batchConvert(
  files: readonly BatchUpload[],
  format: string,
  options: {
    readonly variant?: string;
    readonly tenant?: string;
    readonly onProgress?: (event: BatchProgressEvent) => void;
  } = {},
): Promise<BatchConvertReading> {
  if (files.length === 0) {
    throw new Error('batchConvert needs at least one file');
  }
  if (files.length > MAX_BATCH_FILES) {
    throw new Error(`batchConvert accepts at most ${String(MAX_BATCH_FILES)} files`);
  }
  const row = exportMetadata().find((one) => one.format === format);
  if (row === undefined) {
    throw new Error(
      `batchConvert needs an export format; "${format}" is not exported by cortex-io`,
    );
  }
  const variant = options.variant ?? row.variants[0];
  if (!row.variants.includes(variant)) {
    throw new Error(
      `format "${row.format}" has no variant "${variant}" (known: ${row.variants.join(', ')})`,
    );
  }
  const resolvedTenant = portalTenant(options.tenant);
  const outcomes: BatchConvertFile[] = [];
  let bytes = 0;
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index] as BatchUpload;
    const progress = { index: index + 1, total: files.length, fileName: file.fileName };
    options.onProgress?.({ ...progress, phase: 'start' });
    const converted = await convertUpload(file.fileName, file.bytes, resolvedTenant);
    if (!converted.ok) {
      outcomes.push(
        Object.freeze({
          ok: false as const,
          fileName: file.fileName,
          refusals: converted.refusals,
        }),
      );
      options.onProgress?.({ ...progress, phase: 'done', ok: false });
      continue;
    }
    if (!row.inputKinds.includes(converted.kind)) {
      outcomes.push(
        Object.freeze({
          ok: false as const,
          fileName: file.fileName,
          refusals: Object.freeze([
            Object.freeze({
              reason: 'input-kind',
              detail: `${converted.formatId}: format "${row.format}" needs the "${row.inputKinds.join('/')}" input kind, the upload converted to "${converted.kind}"`,
            }),
          ]),
        }),
      );
      options.onProgress?.({ ...progress, phase: 'done', ok: false });
      continue;
    }
    const artifact = exportKnowledge(converted.input, row.format, { variant });
    const size = new TextEncoder().encode(artifact.text).length;
    bytes += size;
    outcomes.push(
      Object.freeze({
        ok: true as const,
        fileName: file.fileName,
        formatId: converted.formatId,
        kind: converted.kind,
        format: artifact.format,
        variant: artifact.variant,
        extension: artifact.extension,
        mediaType: artifact.mediaType,
        text: artifact.text,
        bytes: size,
      }),
    );
    options.onProgress?.({ ...progress, phase: 'done', ok: true });
  }
  const frozen = Object.freeze(outcomes);
  let convertedCount = 0;
  for (const one of frozen) if (one.ok) convertedCount += 1;
  return Object.freeze({
    tenant: resolvedTenant,
    format: row.format,
    variant,
    files: frozen,
    converted: convertedCount,
    refused: frozen.length - convertedCount,
    bytes,
  });
}

/**
 * The component view of one batch conversion: the tenant, target, variant and totals, plus one
 * badge per file named by its position. Only the labels, counts and format ids enter the tree; file
 * names, exported text and refusal details stay outside it.
 */
export function batchConvertComponent(reading: BatchConvertReading): TreeNode {
  const children: TreeNode[] = [
    metric('tenant', reading.tenant),
    metric('format', reading.format),
    metric('variant', reading.variant),
    metric('files', String(reading.files.length)),
    metric('converted', String(reading.converted)),
    metric('refused', String(reading.refused)),
    metric('bytes', String(reading.bytes)),
  ];
  reading.files.forEach((file, index) => {
    children.push({
      kind: 'badge',
      props: file.ok
        ? { text: `file ${String(index + 1)}: ${file.formatId} → ${file.format}`, tone: 'product' }
        : { text: `file ${String(index + 1)}: refused`, tone: 'gap' },
    });
  });
  return { kind: 'panel', props: { title: 'Batch convert' }, children };
}

/** The base name of a member: directory parts dropped, so a member can never escape the archive. */
function memberStem(fileName: string): string {
  const base = fileName.replace(/^.*[\\/]/s, '');
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return stem === '' ? 'file' : stem;
}

/**
 * Every converted file of a batch as one stored ZIP archive, in batch order.
 *
 * Only converted files join the archive: a refused file has no artifact to put in it, and its
 * refusal stays on the reading. Member names drop any directory part of the uploaded name and
 * replace only the extension with the export's own, so `dir/a.txt` exported as Turtle becomes
 * `a.ttl`; two files that would collide are numbered `a-2.ttl`, `a-3.ttl`. A reading with no
 * converted file has no archive and throws.
 */
export function batchConvertArchive(reading: BatchConvertReading): Uint8Array {
  const entries: ArchiveEntry[] = [];
  const taken = new Set<string>();
  for (const file of reading.files) {
    if (!file.ok) continue;
    const stem = memberStem(file.fileName);
    let name = `${stem}.${file.extension}`;
    let suffix = 1;
    while (taken.has(name)) {
      suffix += 1;
      name = `${stem}-${String(suffix)}.${file.extension}`;
    }
    taken.add(name);
    entries.push({ name, bytes: new TextEncoder().encode(file.text) });
  }
  if (entries.length === 0)
    throw new Error('batchConvertArchive needs at least one converted file');
  return zipStore(entries);
}
