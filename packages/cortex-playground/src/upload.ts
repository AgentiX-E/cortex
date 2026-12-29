/**
 * Upload readings: one file in, the ingestion verdict and a validated component view out.
 *
 * The portal does not decode anything itself. `readUpload` hands the bytes to `cortex-io`'s
 * `ingest` over the built-in registry and turns the outcome into a flat record a view can render:
 * counts, format names and refusal reasons from closed vocabularies, never chunk text. Chunk text
 * is the source's own bytes; a component tree is exactly where untrusted text would become markup,
 * so it stays out of the tree and `uploadComponent` names only vocabulary values.
 */

import { ingest } from '@agentix-e/cortex-io';
import type { NormalisedChunk, Refusal, TableCatalog } from '@agentix-e/cortex-io';
import type { TreeNode } from './components.js';
import { portalTenant } from './tenant.js';

/** The chunk kinds a reading counts, in the order the SPI declares them. */
const CHUNK_KINDS: readonly string[] = ['block', 'turn', 'row', 'symbol'];

/** The column kinds a table summary counts, in the order the catalogue declares them. */
const COLUMN_KINDS: readonly string[] = ['empty', 'numeric', 'boolean', 'date', 'text'];

/** One refusal as a reading carries it: the closed reason plus the decoder's detail. */
export type UploadRefusal = {
  readonly reason: string;
  readonly detail: string;
};

/** One vocabulary value and how many times it occurs. Only non-zero counts are listed. */
export type UploadKindCount = {
  readonly kind: string;
  readonly count: number;
};

/** The table a row-shaped upload produced, summarised by counts and column kinds. */
export type UploadTable = {
  readonly rows: number;
  readonly columns: number;
  readonly columnKinds: readonly UploadKindCount[];
};

/** An upload that produced at least one chunk. Refusals may still be attached. */
export type UploadAccepted = {
  readonly ok: true;
  readonly fileName: string;
  readonly tenant: string;
  readonly formatId: string;
  readonly formatVersion: string;
  readonly sourceHash: string;
  readonly chunks: number;
  readonly anchors: number;
  readonly kinds: readonly UploadKindCount[];
  readonly refusals: readonly UploadRefusal[];
  readonly table?: UploadTable;
};

/** An upload that produced no chunk: the refusals say why. */
export type UploadRejected = {
  readonly ok: false;
  readonly fileName: string;
  readonly refusals: readonly UploadRefusal[];
};

/** What one upload produced. */
export type UploadReading = UploadAccepted | UploadRejected;

function refusalOf(refusal: Refusal): UploadRefusal {
  return Object.freeze({ reason: refusal.reason, detail: refusal.detail });
}

/** Count values in the order `order` names them, skipping values that did not occur. */
function countBy(values: readonly string[], order: readonly string[]): readonly UploadKindCount[] {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const rows: UploadKindCount[] = [];
  for (const kind of order) {
    const count = counts.get(kind);
    if (count !== undefined) rows.push(Object.freeze({ kind, count }));
  }
  return Object.freeze(rows);
}

function kindCounts(chunks: readonly NormalisedChunk[]): readonly UploadKindCount[] {
  return countBy(
    chunks.map((chunk) => chunk.kind),
    CHUNK_KINDS,
  );
}

function tableOf(table: TableCatalog): UploadTable {
  return Object.freeze({
    rows: table.rows,
    columns: table.columns.length,
    columnKinds: countBy(
      table.columns.map((column) => column.kind),
      COLUMN_KINDS,
    ),
  });
}

/**
 * Read one uploaded file through the built-in decoders.
 *
 * A blank file name or a non-`Uint8Array` body is a caller mistake and throws; a source that cannot
 * be decoded is an outcome and returns a rejected reading, because "this file did not decode" is
 * something a portal shows a person and not something it crashes on.
 */
export async function readUpload(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<UploadReading> {
  if (typeof fileName !== 'string' || fileName.trim() === '') {
    throw new Error('readUpload needs a non-blank file name');
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('readUpload needs the file bytes as a Uint8Array');
  }
  const resolvedTenant = portalTenant(tenant);
  const outcome = await ingest(
    { uri: fileName, tenant: resolvedTenant, workspace: 'upload' },
    { readSource: async () => bytes },
  );
  if (!outcome.ok) {
    return Object.freeze({
      ok: false,
      fileName,
      refusals: Object.freeze(outcome.refusals.map(refusalOf)),
    });
  }
  const { bundle } = outcome;
  const table = bundle.table === undefined ? undefined : tableOf(bundle.table);
  return Object.freeze({
    ok: true,
    fileName,
    tenant: resolvedTenant,
    formatId: bundle.formatId,
    formatVersion: bundle.formatVersion,
    sourceHash: bundle.sourceHash,
    chunks: bundle.chunks.length,
    anchors: bundle.anchors.length,
    kinds: kindCounts(bundle.chunks),
    refusals: Object.freeze(bundle.refusals.map(refusalOf)),
    ...(table === undefined ? {} : { table }),
  });
}

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'instrument' | 'gap' | 'product'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The component view of one reading.
 *
 * Every string is a count, a built-in format id or a closed-vocabulary reason, so the tree passes
 * `validateComponent` for any reading `readUpload` returns. A reading a caller assembles by hand
 * with markup in a format id is refused by the renderer instead of drawn.
 */
export function uploadComponent(reading: UploadReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    children.push(metric('format', reading.formatId));
    children.push(metric('chunks', String(reading.chunks)));
    children.push(metric('anchors', String(reading.anchors)));
    for (const entry of reading.kinds) {
      children.push(badge(`${entry.kind} ×${entry.count}`, 'instrument'));
    }
    if (reading.table !== undefined) {
      children.push(metric('table rows', String(reading.table.rows)));
      children.push(metric('table columns', String(reading.table.columns)));
      for (const entry of reading.table.columnKinds) {
        children.push(badge(`${entry.kind} column ×${entry.count}`, 'instrument'));
      }
    }
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'Extraction' }, children };
}
