/**
 * Stateless graph editing: remove numbered triples and append N-Triples lines, with a canonical
 * diff and an N-Triples carrier the no-script page can post back.
 *
 * The portal is script-free, so an editor cannot hold the uploaded graph in a browser variable
 * between two requests. It carries the graph instead: the page prints the canonical rows with a
 * checkbox per row, a textarea for added triples and a hidden `graph` field holding the same graph
 * as N-Triples; posting the form applies the removals and additions, prints the canonical diff and
 * carries the result forward in the same field. Nothing is persisted and no clock or network is
 * touched; the diff is a set difference over canonical quads, so equal edits produce equal pages.
 *
 * Additions are parsed as N-Triples (`parseNTriples`), which is a strict subset of Turtle: a
 * triple is written with absolute IRIs and no prefixes, so a line that needs a `@prefix` is a
 * named refusal rather than a silent empty parse. Removals name 1-based rows of the graph the page
 * showed; an out-of-range row is refused by name rather than dropped.
 */

import {
  canonicalQuads,
  parseNTriples,
  quadKey,
  serializeNTriples,
} from '@agentix-e/cortex-core/ontology';
import type { Quad } from '@agentix-e/cortex-core/ontology';
import {
  createRegistry,
  ingest,
  jsonldAdapter,
  nquadsAdapter,
  ntriplesAdapter,
  rdfaAdapter,
  rdfxmlAdapter,
  trigAdapter,
  turtleAdapter,
} from '@agentix-e/cortex-io';
import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { portalTenant } from './tenant.js';
import { toExportInput } from './transfer.js';
import type { UploadRefusal } from './upload.js';
import { termText } from './validation.js';
import type { TreeNode } from './components.js';

/** The RDF syntaxes a graph upload may use; the same seven the validation page decodes. */
const RDF_REGISTRY = createRegistry([
  turtleAdapter,
  trigAdapter,
  ntriplesAdapter,
  nquadsAdapter,
  rdfxmlAdapter,
  jsonldAdapter,
  rdfaAdapter,
]);

/** At most this many rows are drawn with a checkbox; the page states how many were left out. */
export const MAX_GRAPH_ROWS = 200;

/** One uploaded graph: its name and raw bytes. */
export type GraphEditUpload = {
  readonly fileName: string;
  readonly bytes: Uint8Array;
};

/** One decoded graph input: the syntax it was decoded as and its chunks. */
export type GraphEditInput = {
  readonly fileName: string;
  readonly formatId: string;
  readonly chunks: readonly NormalisedChunk[];
};

/** One edit request: 1-based rows to remove and N-Triples lines to add. */
export type GraphEdits = {
  readonly removeRows: readonly number[];
  readonly addTriples: readonly string[];
};

/** One triple as display text (IRI verbatim, blank `_:label`, quoted literals). */
export type GraphEditTriple = {
  readonly subject: string;
  readonly predicate: string;
  readonly object: string;
};

/** One canonical row: a triple plus its 1-based position in the graph it belongs to. */
export type GraphEditRow = GraphEditTriple & {
  readonly row: number;
};

/** One applied edit step: the set difference it produced and the graph sizes around it. */
export type GraphEditStep = {
  readonly step: number;
  readonly before: number;
  readonly after: number;
  readonly removed: readonly GraphEditTriple[];
  readonly added: readonly GraphEditTriple[];
};

/** The most edit steps one stateless editing session carries forward. */
export const MAX_GRAPH_HISTORY = 20;

/** One graph edit reading: the canonical diff and the result, or the refusals that stopped it. */
export type GraphEditReading =
  | {
      readonly ok: true;
      readonly tenant: string;
      readonly fileName: string;
      readonly formatId: string;
      readonly before: number;
      readonly after: number;
      readonly unchanged: number;
      readonly removed: readonly GraphEditTriple[];
      readonly added: readonly GraphEditTriple[];
      readonly rows: readonly GraphEditRow[];
      readonly resultText: string;
      readonly history: readonly GraphEditStep[];
    }
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

function tripleOf(quad: Quad): GraphEditTriple {
  return {
    subject: termText(quad.s),
    predicate: termText(quad.p),
    object: termText(quad.o),
  };
}

function rowsOf(quads: readonly Quad[]): readonly GraphEditRow[] {
  return quads.map((quad, index) => ({ row: index + 1, ...tripleOf(quad) }));
}

type Applied =
  | {
      readonly ok: true;
      readonly before: number;
      readonly after: number;
      readonly unchanged: number;
      readonly removed: readonly GraphEditTriple[];
      readonly added: readonly GraphEditTriple[];
      readonly rows: readonly GraphEditRow[];
      readonly resultText: string;
    }
  | { readonly ok: false; readonly refusals: readonly UploadRefusal[] };

/**
 * Apply one edit to a quad set: validate the row numbers, parse the added N-Triples, and report
 * the canonical set difference. Row numbers are 1-based positions in the canonical before graph;
 * a row number that is not an integer inside `1..before` is refused by name.
 */
function applyEdits(quads: readonly Quad[], edits: GraphEdits): Applied {
  const before = canonicalQuads(quads);
  for (const row of edits.removeRows) {
    if (!Number.isInteger(row) || row < 1 || row > before.length) {
      return {
        ok: false,
        refusals: [
          {
            reason: 'row-out-of-range',
            detail: `row ${String(row)} is outside 1..${String(before.length)}`,
          },
        ],
      };
    }
  }
  let parsedAdds: readonly Quad[];
  try {
    parsedAdds = parseNTriples(edits.addTriples.join('\n'));
  } catch (error: unknown) {
    return {
      ok: false,
      refusals: [{ reason: 'add-triple-invalid', detail: (error as Error).message }],
    };
  }
  const remove = new Set(edits.removeRows);
  const kept = before.filter((_, index) => !remove.has(index + 1));
  const after = canonicalQuads([...kept, ...parsedAdds]);
  const beforeKeys = new Set(before.map(quadKey));
  const afterKeys = new Set(after.map(quadKey));
  const removed = before.filter((quad) => !afterKeys.has(quadKey(quad))).map(tripleOf);
  const added = after.filter((quad) => !beforeKeys.has(quadKey(quad))).map(tripleOf);
  const unchanged = before.filter((quad) => afterKeys.has(quadKey(quad))).length;
  return {
    ok: true,
    before: before.length,
    after: after.length,
    unchanged,
    removed,
    added,
    rows: rowsOf(after),
    resultText: serializeNTriples(after),
  };
}

function isTriple(value: unknown): value is GraphEditTriple {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row['subject'] === 'string' &&
    typeof row['predicate'] === 'string' &&
    typeof row['object'] === 'string'
  );
}

function triplesField(value: unknown, label: string): readonly GraphEditTriple[] {
  if (!Array.isArray(value) || !value.every(isTriple)) {
    throw new Error(`graph edit history ${label} must be a list of triples`);
  }
  return value.map((triple) => ({
    subject: triple.subject,
    predicate: triple.predicate,
    object: triple.object,
  }));
}

/**
 * Decode the hidden history field of the editor form: blank means no step yet, otherwise a JSON
 * list of `{before, after, removed, added}` step records. Malformed JSON, a non-list, more than
 * {@link MAX_GRAPH_HISTORY} steps, a step without two non-negative integer sizes and a change list
 * that is not triple records are each refused by name (as a thrown Error).
 */
export function graphEditHistoryOf(text: string): readonly GraphEditStep[] {
  if (text.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error('graph edit history is not valid JSON');
  }
  if (!Array.isArray(parsed)) throw new Error('graph edit history must be a JSON list');
  if (parsed.length > MAX_GRAPH_HISTORY) {
    throw new Error(`graph edit history holds more than ${String(MAX_GRAPH_HISTORY)} step(s)`);
  }
  return parsed.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`graph edit history step ${String(index + 1)} is not an object`);
    }
    const row = entry as Record<string, unknown>;
    const before = row['before'];
    const after = row['after'];
    if (
      typeof before !== 'number' ||
      !Number.isInteger(before) ||
      before < 0 ||
      typeof after !== 'number' ||
      !Number.isInteger(after) ||
      after < 0
    ) {
      throw new Error(`graph edit history step ${String(index + 1)} has invalid sizes`);
    }
    return {
      step: index + 1,
      before,
      after,
      removed: triplesField(row['removed'], `step ${String(index + 1)} removed`),
      added: triplesField(row['added'], `step ${String(index + 1)} added`),
    };
  });
}

function readingOf(
  applied: Applied,
  fileName: string,
  formatId: string,
  tenant: string,
  prior: readonly GraphEditStep[],
): GraphEditReading {
  if (!applied.ok) return { ok: false, fileName, refusals: applied.refusals };
  const changed = applied.removed.length > 0 || applied.added.length > 0;
  if (changed && prior.length >= MAX_GRAPH_HISTORY) {
    return {
      ok: false,
      fileName,
      refusals: [
        {
          reason: 'history-full',
          detail: `history holds ${String(MAX_GRAPH_HISTORY)} step(s); reopen the graph to start a new session`,
        },
      ],
    };
  }
  const history: readonly GraphEditStep[] = changed
    ? [
        ...prior,
        {
          step: prior.length + 1,
          before: applied.before,
          after: applied.after,
          removed: applied.removed,
          added: applied.added,
        },
      ]
    : prior;
  return {
    ok: true,
    tenant,
    fileName,
    formatId,
    before: applied.before,
    after: applied.after,
    unchanged: applied.unchanged,
    removed: applied.removed,
    added: applied.added,
    rows: applied.rows,
    resultText: applied.resultText,
    history,
  };
}

/**
 * Apply an edit to one decoded graph input. Chunks that do not fold to a graph are refused by
 * name; the tenant defaults to `portal`.
 */
export function graphEditOf(
  input: GraphEditInput,
  edits: GraphEdits,
  tenant?: string,
  history: readonly GraphEditStep[] = [],
): GraphEditReading {
  const resolvedTenant = portalTenant(tenant);
  const folded = toExportInput(input.chunks);
  if (folded === undefined || folded.kind !== 'graph') {
    return {
      ok: false,
      fileName: input.fileName,
      refusals: [
        {
          reason: 'graph-not-a-graph',
          detail: `${input.fileName} decoded as ${input.formatId} chunks that are not RDF triples`,
        },
      ],
    };
  }
  return readingOf(
    applyEdits(folded.quads, edits),
    input.fileName,
    input.formatId,
    resolvedTenant,
    history,
  );
}

/**
 * Apply an edit to a graph carried as N-Triples text (the hidden `graph` field of the editor
 * form). Text that does not parse is refused as `graph-invalid`.
 */
export function graphEditTextOf(
  text: string,
  edits: GraphEdits,
  tenant?: string,
  history: readonly GraphEditStep[] = [],
): GraphEditReading {
  const resolvedTenant = portalTenant(tenant);
  let quads: readonly Quad[];
  try {
    quads = parseNTriples(text);
  } catch (error: unknown) {
    return {
      ok: false,
      fileName: 'graph',
      refusals: [{ reason: 'graph-invalid', detail: (error as Error).message }],
    };
  }
  return readingOf(applyEdits(quads, edits), 'graph', 'ntriples', resolvedTenant, history);
}

function checkUpload(upload: GraphEditUpload): void {
  if (upload.fileName.trim() === '') {
    throw new Error('readGraphEdit needs a non-blank file name');
  }
  if (!(upload.bytes instanceof Uint8Array)) {
    throw new Error('readGraphEdit needs the file bytes as a Uint8Array');
  }
}

/**
 * Decode one RDF upload through the syntax table and apply an edit to it. A blank name or a
 * non-`Uint8Array` body is a caller mistake and throws; an upload the syntax table refuses or one
 * that does not fold to a graph is a refusal reading.
 */
export async function readGraphEdit(
  upload: GraphEditUpload,
  edits: GraphEdits,
  tenant?: string,
  history: readonly GraphEditStep[] = [],
): Promise<GraphEditReading> {
  checkUpload(upload);
  const resolvedTenant = portalTenant(tenant);
  const outcome = await ingest(
    { uri: upload.fileName, tenant: resolvedTenant, workspace: 'graph-edit' },
    { readSource: async () => upload.bytes, adapters: RDF_REGISTRY },
  );
  if (!outcome.ok) {
    return {
      ok: false,
      fileName: upload.fileName,
      refusals: outcome.refusals.map((refusal) => ({
        reason: refusal.reason,
        detail: `${upload.fileName}: ${refusal.detail}`,
      })),
    };
  }
  const bundle = outcome.bundle;
  return graphEditOf(
    { fileName: upload.fileName, formatId: bundle.formatId, chunks: bundle.chunks },
    edits,
    resolvedTenant,
    history,
  );
}

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'instrument' | 'gap' | 'product'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The closed component view of one graph edit: format, before/after/removed/added/unchanged counts,
 * an edited or unchanged badge and one badge per refusal. No triple text enters the tree.
 */
export function graphEditComponent(reading: GraphEditReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    children.push(metric('format', reading.formatId));
    children.push(metric('before', String(reading.before)));
    children.push(metric('after', String(reading.after)));
    children.push(metric('removed', String(reading.removed.length)));
    children.push(metric('added', String(reading.added.length)));
    children.push(metric('unchanged', String(reading.unchanged)));
    children.push(metric('history steps', String(reading.history.length)));
    children.push(
      reading.removed.length === 0 && reading.added.length === 0
        ? badge('no change', 'product')
        : badge('edited', 'instrument'),
    );
    children.push(badge('no refusals', 'product'));
  } else {
    children.push(badge('refused', 'gap'));
    for (const refusal of reading.refusals) {
      children.push(badge(`refused: ${refusal.reason}`, 'gap'));
    }
  }
  return { kind: 'panel', props: { title: 'Graph edit' }, children };
}
