/**
 * Upload-to-export transfer: turn one uploaded file into a `cortex-io` export input.
 *
 * A portal that only reports how many chunks a file produced stops at the question "did it
 * parse?". The next question a person asks is "can I take that knowledge elsewhere?" — as a table,
 * as RDF, as OWL, as an OKF bundle. This module answers it without running a second parser:
 * `convertUpload` decodes the bytes with the same `ingest` the upload reading uses, then
 * `toExportInput` maps the decoded chunks to the export layer's discriminated input:
 *
 * - row chunks that carry cells become a `TableInput` (columns in first-seen order);
 * - symbol chunks whose labels name a subject, a predicate and an object become a `GraphInput`,
 *   with blank nodes, typed/tagged literals, RDF 1.2 directional language tags and triple terms
 *   rebuilt as core `Term`s and a `graph` label kept as a named graph (which is how a TriG upload
 *   round-trips its graph names);
 * - anything else is refused with `not-representable` rather than guessed into a shape it is not.
 *
 * Pure value mapping apart from the `ingest` call, so every branch is asserted with hand-built
 * chunks and the end-to-end routes with real uploads.
 */

import type { GraphInput, TableInput } from '@agentix-e/cortex-io';
import type { Quad, Term } from '@agentix-e/cortex-core/ontology';
import { ingest } from '@agentix-e/cortex-io';
import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { portalTenant } from './tenant.js';

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const RDF_DIR_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString';

/** One refusal from a conversion: an ingestion reason or the portal's own `not-representable`. */
export type ConvertRefusal = {
  readonly reason: string;
  readonly detail: string;
};

/** What one conversion produced: a usable export input, or the refusals why not. */
export type ConvertReading =
  | {
      readonly ok: true;
      readonly tenant: string;
      readonly formatId: string;
      readonly kind: 'graph' | 'table';
      readonly sourceHash: string;
      readonly input: GraphInput | TableInput;
    }
  | { readonly ok: false; readonly refusals: readonly ConvertRefusal[] };

function termFromLabel(text: string): Term {
  return text.startsWith('_:')
    ? { kind: 'blank', label: text.slice(2) }
    : { kind: 'iri', value: text };
}

type LabelRecord = Readonly<Record<string, unknown>>;

function directionOf(raw: unknown): 'ltr' | 'rtl' | undefined | null {
  if (raw === undefined) return undefined;
  return raw === 'ltr' || raw === 'rtl' ? raw : null;
}

/** Rebuild one labelled term, including a triple term's recursive `{subject, predicate, object}`. */
function termFromLabelRecord(label: LabelRecord): Term | undefined {
  const kind = label['kind'];
  const text = label['text'];
  if (typeof kind !== 'string' || typeof text !== 'string') return undefined;
  if (kind === 'iri') return { kind: 'iri', value: text };
  if (kind === 'blank') {
    return text.startsWith('_:') && text.length > 2
      ? { kind: 'blank', label: text.slice(2) }
      : undefined;
  }
  if (kind === 'literal') {
    const language = label['language'];
    const direction = directionOf(label['direction']);
    if (direction === null) return undefined;
    if (typeof language !== 'string' && direction !== undefined) return undefined;
    const datatype =
      typeof label['datatype'] === 'string'
        ? label['datatype']
        : language === undefined
          ? XSD_STRING
          : direction === undefined
            ? RDF_LANG_STRING
            : RDF_DIR_LANG_STRING;
    return {
      kind: 'literal',
      value: text,
      datatype,
      ...(typeof language === 'string' ? { language } : {}),
      ...(direction === undefined ? {} : { direction }),
    };
  }
  if (kind === 'triple') {
    const nested = label['triple'];
    return typeof nested === 'object' && nested !== null
      ? tripleTermFrom(nested as LabelRecord)
      : undefined;
  }
  return undefined;
}

function tripleTermFrom(record: LabelRecord): Term | undefined {
  const subject = termFromLabelRecord(record['subject'] as LabelRecord);
  const predicate = termFromLabelRecord(record['predicate'] as LabelRecord);
  const object = termFromLabelRecord(record['object'] as LabelRecord);
  if (subject === undefined || object === undefined) return undefined;
  if (predicate === undefined || predicate.kind !== 'iri') return undefined;
  return { kind: 'triple', subject, predicate, object };
}

function objectFromLabels(labels: Readonly<Record<string, string>>): Term | undefined {
  const kind = labels['objectKind'];
  const value = labels['object'];
  if (kind === undefined || value === undefined) return undefined;
  if (kind === 'iri') return { kind: 'iri', value };
  if (kind === 'blank') {
    return value.startsWith('_:') && value.length > 2
      ? { kind: 'blank', label: value.slice(2) }
      : undefined;
  }
  if (kind === 'triple') {
    const raw = labels['objectTriple'];
    if (raw === undefined) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    return tripleTermFrom(parsed as LabelRecord);
  }
  if (kind !== 'literal') return undefined;
  const language = labels['objectLanguage'];
  const direction = directionOf(labels['objectDirection']);
  if (direction === null) return undefined;
  if (direction !== undefined && language === undefined) return undefined;
  const datatype =
    labels['objectDatatype'] ??
    (language === undefined
      ? XSD_STRING
      : direction === undefined
        ? RDF_LANG_STRING
        : RDF_DIR_LANG_STRING);
  return {
    kind: 'literal',
    value,
    datatype,
    ...(language === undefined ? {} : { language }),
    ...(direction === undefined ? {} : { direction }),
  };
}

type QuadOf = { readonly quad: Quad; readonly graph?: string };

function quadOfLabels(labels: Readonly<Record<string, string>>): QuadOf | undefined {
  const subject = labels['subject'];
  const predicate = labels['predicate'];
  if (subject === undefined || predicate === undefined) return undefined;
  const object = objectFromLabels(labels);
  if (object === undefined) return undefined;
  const graph = labels['graph'];
  return {
    quad: { s: termFromLabel(subject), p: { kind: 'iri', value: predicate }, o: object },
    ...(graph === undefined ? {} : { graph }),
  };
}

type TableRowChunk = NormalisedChunk & {
  readonly kind: 'row';
  readonly cells: Readonly<Record<string, string>>;
};

function isRowChunk(chunk: NormalisedChunk): chunk is TableRowChunk {
  return chunk.kind === 'row' && chunk.cells !== undefined;
}

function isTableChunk(chunk: NormalisedChunk): boolean {
  return isRowChunk(chunk) || (chunk.kind === 'block' && chunk.labels?.['role'] === 'header');
}

function buildTable(chunks: readonly NormalisedChunk[]): TableInput {
  const rows = chunks.filter(isRowChunk);
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row.cells)) {
      if (!columns.includes(key)) columns.push(key);
    }
  }
  return {
    kind: 'table',
    columns,
    rows: rows.map((row) => columns.map((column) => row.cells[column] ?? '')),
  };
}

function graphOf(chunks: readonly NormalisedChunk[]): GraphInput | undefined {
  const quads: Quad[] = [];
  const named = new Map<string, Quad[]>();
  for (const chunk of chunks) {
    if (chunk.kind !== 'symbol' || chunk.labels === undefined) return undefined;
    const parsed = quadOfLabels(chunk.labels);
    if (parsed === undefined) return undefined;
    if (parsed.graph === undefined) {
      quads.push(parsed.quad);
      continue;
    }
    const bucket = named.get(parsed.graph);
    if (bucket === undefined) named.set(parsed.graph, [parsed.quad]);
    else bucket.push(parsed.quad);
  }
  const graphs = [...named.entries()].map(([name, list]) => ({ name, quads: list }));
  return { kind: 'graph', quads, ...(graphs.length === 0 ? {} : { graphs }) };
}

/**
 * Map decoded chunks to one export input, or `undefined` when they are neither a full table nor a
 * graph of full triples. Columns are in first-seen order; a missing cell reads as the empty string.
 */
export function toExportInput(
  chunks: readonly NormalisedChunk[],
): GraphInput | TableInput | undefined {
  if (chunks.length === 0) return undefined;
  if (chunks.every(isTableChunk)) return buildTable(chunks);
  if (chunks.every((chunk) => chunk.kind === 'symbol')) return graphOf(chunks);
  return undefined;
}

/**
 * Decode one uploaded file and map it to an export input.
 *
 * A blank name or a non-`Uint8Array` body is a caller mistake and throws (the same contract as
 * `readUpload`); a source the built-in decoders refuse or whose chunks are not representable is an
 * outcome carrying every refusal.
 */
export async function convertUpload(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<ConvertReading> {
  if (typeof fileName !== 'string' || fileName.trim() === '') {
    throw new Error('convertUpload needs a non-blank file name');
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('convertUpload needs the file bytes as a Uint8Array');
  }
  const resolvedTenant = portalTenant(tenant);
  const outcome = await ingest(
    { uri: fileName, tenant: resolvedTenant, workspace: 'upload' },
    { readSource: async () => bytes },
  );
  if (!outcome.ok) {
    return Object.freeze({
      ok: false,
      refusals: Object.freeze(
        outcome.refusals.map((refusal) =>
          Object.freeze({ reason: refusal.reason, detail: refusal.detail }),
        ),
      ),
    });
  }
  const { bundle } = outcome;
  const input = toExportInput(bundle.chunks);
  if (input === undefined) {
    return Object.freeze({
      ok: false,
      refusals: Object.freeze([
        Object.freeze({
          reason: 'not-representable',
          detail: `${bundle.formatId} produced ${bundle.chunks.length} chunk(s) that form neither a table nor a graph`,
        }),
      ]),
    });
  }
  return Object.freeze({
    ok: true,
    tenant: resolvedTenant,
    formatId: bundle.formatId,
    kind: input.kind,
    sourceHash: bundle.sourceHash,
    input,
  });
}
