/**
 * The task-evidence graph as a value: canonical fold, conflict rule, quarantine, derived edges.
 *
 * ## Why a snapshot is not a library
 *
 * The same argument as `terms.ts` applies one layer up. A snapshot that owns a cursor, a write path
 * or a cache cannot be compared across two runs, and "this answer was computed against that graph"
 * stops being checkable. So a snapshot is a frozen record set with one fingerprint. It has no clock,
 * no I/O and no random source; two builds of the same content produce the same bytes whatever order
 * the records arrived in and whatever chunk size the caller chose.
 *
 * ## The rules, stated as functions of the record set
 *
 * - **Normalisation** — a record is `{ type, pk, fields, links }`; its identity is `type/pk`, its
 *   fields must be canonical JSON, and a link names a relation and a target identity.
 * - **Folding** — records sharing `κ = (type, pk)` are counted. When they differ, the canonical
 *   smaller body is kept and the larger ones are recorded as a conflict; the count is kept beside it
 *   because "four mentions of the same entity" is evidence, not noise.
 * - **Quarantine** — with `quarantine` on, a malformed record or one with a dangling object link is
 *   excluded and counted, repeating until no link dangles. With it off, the same input is a refusal:
 *   silently dropping is a choice the caller must make explicitly.
 * - **Derivation** — edges that follow from the data (same-city co-location, and any rule a caller
 *   declares) are computed by rules here, never accepted from a model.
 * - **Chunking** — records are sorted and cut into chunks for presentation; the fingerprint is over
 *   the sorted content, so chunk boundaries cannot move it.
 */

import { sha256Hex } from '../../cache/sha256.js';
import { canonicalJson } from '../canonical.js';
import { codePointCompare } from '../terms.js';

/** One object link on a record. */
export type EntityLink = { readonly relation: string; readonly target: string };

/** The input shape of one record. */
export type SnapshotRecordInput = {
  readonly type: string;
  readonly pk: string;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly links?: readonly { readonly relation: string; readonly target: string }[];
};

/** One normalised record. */
export type SnapshotRecord = {
  readonly id: string;
  readonly type: string;
  readonly pk: string;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly links: readonly EntityLink[];
};

/** A collapsed `(type, pk)` group whose bodies disagreed. */
export type SnapshotConflict = {
  readonly id: string;
  /** Canonical JSON of the kept body. */
  readonly kept: string;
  /** Canonical JSON of the bodies that lost, sorted. */
  readonly dropped: readonly string[];
};

/** One rule that turns equal field values into an edge. */
export type DeriveRule = {
  readonly field: string;
  readonly relation: string;
  readonly types?: readonly string[];
};

/** One derived edge. */
export type DerivedEdge = {
  readonly relation: string;
  readonly from: string;
  readonly to: string;
};

/** The snapshot value. */
export type GraphSnapshot = {
  readonly fingerprint: string;
  readonly records: readonly SnapshotRecord[];
  readonly chunks: readonly (readonly SnapshotRecord[])[];
  readonly folds: Readonly<Record<string, number>>;
  readonly conflicts: readonly SnapshotConflict[];
  readonly quarantined: number;
  readonly derived: readonly DerivedEdge[];
};

/** The lookup view over a snapshot, built once and frozen. */
export type GraphIndex = {
  readonly byId: ReadonlyMap<string, SnapshotRecord>;
  readonly idsByType: ReadonlyMap<string, readonly string[]>;
  readonly out: ReadonlyMap<string, readonly EntityLink[]>;
  readonly inbound: ReadonlyMap<
    string,
    readonly { readonly from: string; readonly relation: string }[]
  >;
};

/** Options for a build or a merge. */
export type SnapshotOptions = {
  readonly chunkSize?: number;
  readonly quarantine?: boolean;
  readonly derive?: readonly DeriveRule[];
};

/** One result of a build or a merge. */
export type SnapshotReading =
  | { readonly ok: true; readonly snapshot: GraphSnapshot }
  | { readonly ok: false; readonly code: string };

/** The default derivation: entities of any type sharing a `city` are co-located. */
export const DEFAULT_DERIVE_RULES: readonly DeriveRule[] = Object.freeze([
  Object.freeze({ field: 'city', relation: 'same-location' }),
]);

const IDENT = /^[A-Za-z0-9_.-]+$/;

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function freezeDeep(value: unknown): void {
  if (!isPlain(value) && !Array.isArray(value)) return;
  for (const entry of Object.values(value as Record<string, unknown>)) freezeDeep(entry);
  Object.freeze(value);
}

function normaliseRecord(raw: unknown): SnapshotRecord | null {
  if (!isPlain(raw)) return null;
  const type = raw.type;
  const pk = raw.pk;
  if (typeof type !== 'string' || !IDENT.test(type)) return null;
  if (typeof pk !== 'string' || !IDENT.test(pk)) return null;
  const fields = raw.fields === undefined ? {} : raw.fields;
  if (!isPlain(fields)) return null;
  try {
    canonicalJson(fields);
  } catch {
    return null;
  }
  const rawLinks = raw.links === undefined ? [] : raw.links;
  if (!Array.isArray(rawLinks)) return null;
  const links: EntityLink[] = [];
  for (const entry of rawLinks) {
    if (!isPlain(entry)) return null;
    if (typeof entry.relation !== 'string' || entry.relation === '') return null;
    if (typeof entry.target !== 'string' || entry.target === '') return null;
    links.push(Object.freeze({ relation: entry.relation, target: entry.target }));
  }
  links.sort(
    (a, b) => codePointCompare(a.relation, b.relation) || codePointCompare(a.target, b.target),
  );
  const uniqueLinks = links.filter(
    (link, position) =>
      position === 0 ||
      link.relation !== links[position - 1]?.relation ||
      link.target !== links[position - 1]?.target,
  );
  const copy = JSON.parse(JSON.stringify(fields)) as Record<string, unknown>;
  freezeDeep(copy);
  return Object.freeze({
    id: `${type}/${pk}`,
    type,
    pk,
    fields: Object.freeze(copy),
    links: Object.freeze(uniqueLinks),
  });
}

function foldEntries(
  folds: Readonly<Record<string, number>>,
): readonly (readonly [string, number])[] {
  return Object.freeze(
    Object.keys(folds)
      .sort(codePointCompare)
      .map((key) => Object.freeze([key, folds[key] as number] as const)),
  );
}

function fingerprintOf(
  records: readonly SnapshotRecord[],
  folds: Readonly<Record<string, number>>,
  derived: readonly DerivedEdge[],
): string {
  return sha256Hex(canonicalJson({ records, folds: foldEntries(folds), derived }));
}

function deriveEdges(
  records: readonly SnapshotRecord[],
  rules: readonly DeriveRule[],
): DerivedEdge[] {
  const edges: DerivedEdge[] = [];
  for (const rule of rules) {
    const groups = new Map<string, string[]>();
    for (const record of records) {
      if (rule.types !== undefined && !rule.types.includes(record.type)) continue;
      const value = record.fields[rule.field];
      if (typeof value !== 'string') continue;
      const bucket = groups.get(value);
      if (bucket === undefined) groups.set(value, [record.id]);
      else bucket.push(record.id);
    }
    for (const ids of groups.values()) {
      const sorted = [...ids].sort(codePointCompare);
      for (let i = 0; i < sorted.length; i += 1) {
        for (let j = i + 1; j < sorted.length; j += 1) {
          edges.push({
            relation: rule.relation,
            from: sorted[i] as string,
            to: sorted[j] as string,
          });
        }
      }
    }
  }
  edges.sort(
    (a, b) =>
      codePointCompare(a.relation, b.relation) ||
      codePointCompare(a.from, b.from) ||
      codePointCompare(a.to, b.to),
  );
  return edges;
}

/**
 * Build a snapshot from records. Reversing the input or changing the chunk size cannot change the
 * fingerprint: both are functions of the sorted content.
 */
export function buildGraphSnapshot(records: unknown, options: SnapshotOptions): SnapshotReading {
  if (!Array.isArray(records)) return { ok: false, code: 'not-a-record-list' };
  const chunkSize = options.chunkSize === undefined ? 64 : options.chunkSize;
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) return { ok: false, code: 'bad-chunk-size' };
  const quarantine = options.quarantine === true;
  const rules = options.derive === undefined ? DEFAULT_DERIVE_RULES : options.derive;
  const accepted: SnapshotRecord[] = [];
  let quarantined = 0;
  for (const raw of records) {
    const record = normaliseRecord(raw);
    if (record === null) {
      if (!quarantine) return { ok: false, code: 'malformed-record' };
      quarantined += 1;
      continue;
    }
    accepted.push(record);
  }
  let current = accepted;
  for (;;) {
    const ids = new Set(current.map((record) => record.id));
    const bad = current.filter((record) => record.links.some((link) => !ids.has(link.target)));
    if (bad.length === 0) break;
    if (!quarantine) return { ok: false, code: 'dangling-link' };
    quarantined += bad.length;
    const badSet = new Set(bad);
    current = current.filter((record) => !badSet.has(record));
  }
  const byId = new Map<string, SnapshotRecord[]>();
  for (const record of current) {
    const bucket = byId.get(record.id);
    if (bucket === undefined) byId.set(record.id, [record]);
    else bucket.push(record);
  }
  const folds: Record<string, number> = {};
  const conflicts: SnapshotConflict[] = [];
  const kept: SnapshotRecord[] = [];
  for (const id of [...byId.keys()].sort(codePointCompare)) {
    const bucket = (byId.get(id) as SnapshotRecord[]).map((record) => ({
      record,
      canonical: canonicalJson(record),
    }));
    bucket.sort((a, b) => codePointCompare(a.canonical, b.canonical));
    folds[id] = bucket.length;
    kept.push((bucket[0] as { record: SnapshotRecord }).record);
    const distinct: string[] = [];
    for (const entry of bucket) {
      if (distinct[distinct.length - 1] !== entry.canonical) distinct.push(entry.canonical);
    }
    if (distinct.length > 1) {
      conflicts.push(
        Object.freeze({
          id,
          kept: distinct[0] as string,
          dropped: Object.freeze(distinct.slice(1)),
        }),
      );
    }
  }
  const chunks: SnapshotRecord[][] = [];
  for (let start = 0; start < kept.length; start += chunkSize) {
    chunks.push(kept.slice(start, start + chunkSize));
  }
  const derived = deriveEdges(kept, rules);
  const frozenFolds = Object.freeze({ ...folds });
  const snapshot: GraphSnapshot = Object.freeze({
    fingerprint: fingerprintOf(kept, frozenFolds, derived),
    records: Object.freeze(kept),
    chunks: Object.freeze(chunks.map((chunk) => Object.freeze(chunk))),
    folds: frozenFolds,
    conflicts: Object.freeze(conflicts),
    quarantined,
    derived: Object.freeze(derived),
  });
  return { ok: true, snapshot };
}

/** The lookup view over a snapshot: by identity, by type, outgoing and inbound links. */
export function graphIndex(snapshot: GraphSnapshot): GraphIndex {
  const byId = new Map<string, SnapshotRecord>();
  const idsByType = new Map<string, string[]>();
  const out = new Map<string, readonly EntityLink[]>();
  const inbound = new Map<string, { from: string; relation: string }[]>();
  for (const record of snapshot.records) {
    byId.set(record.id, record);
    const byType = idsByType.get(record.type);
    if (byType === undefined) idsByType.set(record.type, [record.id]);
    else byType.push(record.id);
    out.set(record.id, record.links);
    for (const link of record.links) {
      const list = inbound.get(link.target);
      const entry = { from: record.id, relation: link.relation };
      if (list === undefined) inbound.set(link.target, [entry]);
      else list.push(entry);
    }
  }
  for (const [key, list] of inbound)
    inbound.set(
      key,
      list.sort((a, b) => codePointCompare(a.from, b.from)),
    );
  return Object.freeze({ byId, idsByType, out, inbound });
}

/** Verify a snapshot's own consistency: digest, and that every link resolves inside it. */
export function gateGraph(
  snapshot: GraphSnapshot,
): { readonly ok: true } | { readonly ok: false; readonly code: string } {
  if (
    !isPlain(snapshot) ||
    !Array.isArray(snapshot.records) ||
    typeof snapshot.fingerprint !== 'string'
  ) {
    return { ok: false, code: 'not-a-snapshot' };
  }
  const recomputed = fingerprintOf(snapshot.records, snapshot.folds, snapshot.derived);
  if (recomputed !== snapshot.fingerprint) return { ok: false, code: 'snapshot-digest-mismatch' };
  const ids = new Set(snapshot.records.map((record) => record.id));
  for (const record of snapshot.records) {
    for (const link of record.links) {
      if (!ids.has(link.target)) return { ok: false, code: 'dangling-link' };
    }
  }
  return { ok: true };
}

/** Verify that a result table only names entities the snapshot holds. */
export function gateRows(
  value: unknown,
  snapshot: GraphSnapshot,
): { readonly ok: true } | { readonly ok: false; readonly code: string } {
  if (!Array.isArray(value)) return { ok: false, code: 'not-rows' };
  const ids = new Set(snapshot.records.map((record) => record.id));
  for (const row of value) {
    if (!isPlain(row)) return { ok: false, code: 'row-outside-snapshot' };
    if (typeof row.id !== 'string' || !ids.has(row.id))
      return { ok: false, code: 'row-outside-snapshot' };
  }
  return { ok: true };
}

/**
 * Incremental merge: `previous ⊕ new records`, folded by the same rules.
 *
 * It is defined as a re-fold of the kept records plus the new chunk, which makes it equal to a
 * build over the concatenation and therefore associative; conflict records are recomputed over the
 * merged set, and the previous quarantine count is carried forward.
 */
export function mergeSnapshots(
  previous: GraphSnapshot,
  records: unknown,
  options: SnapshotOptions,
): SnapshotReading {
  if (!isPlain(previous) || !Array.isArray(previous.records)) {
    return { ok: false, code: 'not-a-snapshot' };
  }
  const base = previous.records.map((record) => ({
    type: record.type,
    pk: record.pk,
    fields: record.fields,
    links: record.links,
  }));
  const combined = Array.isArray(records) ? [...base, ...records] : records;
  const reading = buildGraphSnapshot(combined, options);
  if (!reading.ok) return reading;
  if (previous.quarantined === 0) return reading;
  return {
    ok: true,
    snapshot: Object.freeze({
      ...reading.snapshot,
      quarantined: previous.quarantined + reading.snapshot.quarantined,
    }),
  };
}
