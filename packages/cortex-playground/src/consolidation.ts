/**
 * The memory consolidation workbench: apply one access batch to a stored memory snapshot through
 * the kernel's FSRS / Hebbian consolidation and report what changed.
 *
 * ## What the reading answers
 *
 * A reader handing the portal a snapshot of a `Map<string, MemoryValue>` store and an access batch
 * wants to see three things: which entries survived, how stability, difficulty and retrievability
 * moved for each, and which co-activated pairs gained an edge (and what the edges weigh after the
 * decay pass). The kernel's `consolidate()` decides every one of those; this module only validates
 * the snapshot, calls it once, and reads the results back off the same store the kernel mutated, so
 * the reading cannot disagree with the arithmetic.
 *
 * ## Why the snapshot is validated field by field
 *
 * The upload is untrusted JSON. Each field the kernel reads is checked and named: a malformed
 * document is refused as `malformed-json`, a bad top-level field as `invalid-now`,
 * `invalid-forgetting-threshold`, `invalid-decay`, `invalid-memories` or `invalid-accesses`, a bad
 * memory entry as `invalid-memory` / `invalid-memory-field`, a repeated id as `duplicate-memory-id`,
 * a bad access as `invalid-access` / `invalid-access-field`, and an access or co-activation naming
 * an undeclared memory as `unknown-memory` / `unknown-coactive-memory`. Validation is staged: a
 * snapshot with a structural refusal is not run, and an entry-level refusal stops before the
 * accesses are read, so one broken field never produces a cascade of unrelated complaints.
 *
 * ## Optional fields and defaults
 *
 * Only the fields consolidation reads are required on a memory: `id`, `stability`, `difficulty` and
 * `lastAccessedAt`. The rest of `MemoryValue` (`content`, `value`, `confidence`, `source`,
 * `sourceTrust`, `type`, `tags`, `createdAt`, `reads`) is accepted when present and validated when
 * it is, and defaulted to the same neutral values `createMemory` uses otherwise; none of those
 * fields influences the counts this reading prints. The clock is never read: `now` and every
 * timestamp come from the snapshot.
 */

import {
  MemoryGraph,
  consolidate,
  retrievability,
  type AccessRecord,
  type MemoryType,
  type MemoryValue,
} from '@agentix-e/cortex-core';

import { portalTenant } from './tenant.js';
import type { UploadRefusal } from './upload.js';

const MEMORY_TYPES: readonly MemoryType[] = ['episodic', 'semantic', 'procedural'];

/** One memory before and after the batch: `null` after values mark a forgotten entry. */
export type ConsolidationMemoryRow = {
  readonly id: string;
  readonly stabilityBefore: number;
  readonly difficultyBefore: number;
  readonly retrievabilityBefore: number;
  readonly lastAccessedBefore: number;
  readonly stabilityAfter: number | null;
  readonly difficultyAfter: number | null;
  readonly retrievabilityAfter: number | null;
  readonly lastAccessedAfter: number | null;
  readonly forgotten: boolean;
};

/** One co-activated pair the batch strengthened, with the edge weight after the decay pass. */
export type ConsolidationEdgeRow = {
  readonly a: string;
  readonly b: string;
  readonly weight: number;
};

/** One consolidation reading: the outcome of the batch, or the refusals that stopped it. */
export type ConsolidationReading =
  | {
      readonly ok: true;
      readonly tenant: string;
      readonly fileName: string;
      readonly now: number;
      /** The threshold applied, or `null` for the kernel's default. */
      readonly forgettingThreshold: number | null;
      readonly decay: boolean;
      readonly memoryCount: number;
      readonly retained: number;
      readonly accessCount: number;
      readonly strengthened: number;
      readonly forgotten: number;
      readonly decayedEdges: number;
      readonly edges: readonly ConsolidationEdgeRow[];
      readonly memories: readonly ConsolidationMemoryRow[];
    }
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function refused(fileName: string, refusals: readonly UploadRefusal[]): ConsolidationReading {
  return { ok: false, fileName, refusals };
}

/**
 * Read one memory entry: the four fields consolidation uses are required, the rest of
 * `MemoryValue` is optional and validated only when stated. Returns `undefined` after recording
 * one named refusal per bad field.
 */
function readMemory(
  entry: unknown,
  index: number,
  refusals: UploadRefusal[],
): MemoryValue | undefined {
  const at = `memories[${String(index)}]`;
  if (!isRecord(entry)) {
    refusals.push({ reason: 'invalid-memory', detail: `${at} must be an object` });
    return undefined;
  }
  let ok = true;
  const fail = (field: string, detail: string): void => {
    ok = false;
    refusals.push({ reason: 'invalid-memory-field', detail: `${at}.${field} ${detail}` });
  };

  const id = entry['id'];
  if (typeof id !== 'string' || id.trim() === '') fail('id', 'must be a non-blank string');
  const stability = entry['stability'];
  if (!isFiniteNumber(stability) || stability <= 0) {
    fail('stability', 'must be a finite number greater than 0');
  }
  const difficulty = entry['difficulty'];
  if (!isFiniteNumber(difficulty) || difficulty < 1 || difficulty > 10) {
    fail('difficulty', 'must be a number in [1, 10]');
  }
  const lastAccessedAt = entry['lastAccessedAt'];
  if (!isFiniteNumber(lastAccessedAt)) {
    fail('lastAccessedAt', 'must be a finite epoch-millisecond number');
  }

  const contentRaw = entry['content'];
  let content = '';
  if (contentRaw !== undefined) {
    if (typeof contentRaw === 'string') content = contentRaw;
    else fail('content', 'must be a string');
  }
  const unit = (key: string, fallback: number): number => {
    const raw = entry[key];
    if (raw === undefined) return fallback;
    if (isFiniteNumber(raw) && raw >= 0 && raw <= 1) return raw;
    fail(key, 'must be a number in [0, 1]');
    return fallback;
  };
  const value = unit('value', 0.5);
  const confidence = unit('confidence', 1);
  const sourceTrust = unit('sourceTrust', 0.5);
  const sourceRaw = entry['source'];
  let source = 'snapshot';
  if (sourceRaw !== undefined) {
    if (typeof sourceRaw === 'string') source = sourceRaw;
    else fail('source', 'must be a string');
  }
  const typeRaw = entry['type'];
  let type: MemoryType = 'episodic';
  if (typeRaw !== undefined) {
    if (typeof typeRaw === 'string' && (MEMORY_TYPES as readonly string[]).includes(typeRaw)) {
      type = typeRaw as MemoryType;
    } else {
      fail('type', 'must be "episodic", "semantic" or "procedural"');
    }
  }
  const tagsRaw = entry['tags'];
  let tags: string[] = [];
  if (tagsRaw !== undefined) {
    if (Array.isArray(tagsRaw) && tagsRaw.every((tag) => typeof tag === 'string')) {
      tags = [...(tagsRaw as string[])];
    } else {
      fail('tags', 'must be an array of strings');
    }
  }
  const createdRaw = entry['createdAt'];
  let createdAt = isFiniteNumber(lastAccessedAt) ? lastAccessedAt : 0;
  if (createdRaw !== undefined) {
    if (isFiniteNumber(createdRaw)) createdAt = createdRaw;
    else fail('createdAt', 'must be a finite epoch-millisecond number');
  }
  const readsRaw = entry['reads'];
  let reads = 0;
  if (readsRaw !== undefined) {
    if (typeof readsRaw === 'number' && Number.isInteger(readsRaw) && readsRaw >= 0) {
      reads = readsRaw;
    } else {
      fail('reads', 'must be a non-negative integer');
    }
  }

  if (!ok) return undefined;
  return {
    id: id as string,
    content,
    value,
    confidence,
    source,
    sourceTrust,
    type,
    tags,
    createdAt,
    lastAccessedAt: lastAccessedAt as number,
    stability: stability as number,
    difficulty: difficulty as number,
    reads,
  };
}

/**
 * Read one access entry: the memory id must name a declared memory, the outcome must be one of
 * the two kernel outcomes and the timestamp must be a finite number; `coactiveWith` is optional
 * and every id it names must be declared too.
 */
function readAccess(
  entry: unknown,
  index: number,
  known: ReadonlySet<string>,
  refusals: UploadRefusal[],
): AccessRecord | undefined {
  const at = `accesses[${String(index)}]`;
  if (!isRecord(entry)) {
    refusals.push({ reason: 'invalid-access', detail: `${at} must be an object` });
    return undefined;
  }
  let ok = true;
  const fail = (reason: string, detail: string): void => {
    ok = false;
    refusals.push({ reason, detail });
  };
  const memoryId = entry['memoryId'];
  if (typeof memoryId !== 'string' || memoryId.trim() === '') {
    fail('invalid-access-field', `${at}.memoryId must be a non-blank string`);
  } else if (!known.has(memoryId)) {
    fail('unknown-memory', `${at}.memoryId "${memoryId}" is not a declared memory`);
  }
  const outcome = entry['outcome'];
  if (outcome !== 'success' && outcome !== 'failure') {
    fail('invalid-access-field', `${at}.outcome must be "success" or "failure"`);
  }
  const time = entry['at'];
  if (!isFiniteNumber(time)) {
    fail('invalid-access-field', `${at}.at must be a finite epoch-millisecond number`);
  }
  const coactiveRaw = entry['coactiveWith'];
  let coactiveWith: string[] | undefined;
  if (coactiveRaw !== undefined) {
    if (
      !Array.isArray(coactiveRaw) ||
      coactiveRaw.some((other) => typeof other !== 'string' || other.trim() === '')
    ) {
      fail('invalid-access-field', `${at}.coactiveWith must be an array of non-blank memory ids`);
    } else {
      for (const other of coactiveRaw as string[]) {
        if (!known.has(other)) {
          fail('unknown-coactive-memory', `${at}.coactiveWith "${other}" is not a declared memory`);
        }
      }
      coactiveWith = [...(coactiveRaw as string[])];
    }
  }
  if (!ok) return undefined;
  return {
    memoryId: memoryId as string,
    outcome: outcome as 'success' | 'failure',
    at: time as number,
    ...(coactiveWith === undefined ? {} : { coactiveWith }),
  };
}

/**
 * Apply one access batch to a snapshot of a memory store and read back what changed.
 *
 * The snapshot is a JSON object: `now` (required, epoch milliseconds), `memories` (required, an
 * array of memory entries) and optionally `forgettingThreshold` (in `[0, 1]`), `decay` (boolean)
 * and `accesses` (an array of access entries; omitted means an empty batch).
 */
export function consolidationOf(
  fileName: string,
  text: string,
  tenant: string,
): ConsolidationReading {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error: unknown) {
    return refused(fileName, [{ reason: 'malformed-json', detail: (error as Error).message }]);
  }
  if (!isRecord(raw)) {
    return refused(fileName, [
      { reason: 'not-an-object', detail: 'the snapshot must be a JSON object' },
    ]);
  }

  const structural: UploadRefusal[] = [];
  const now = raw['now'];
  if (!isFiniteNumber(now)) {
    structural.push({
      reason: 'invalid-now',
      detail: 'now must be a finite epoch-millisecond number',
    });
  }
  const thresholdRaw = raw['forgettingThreshold'];
  let forgettingThreshold: number | undefined;
  if (thresholdRaw !== undefined) {
    if (isFiniteNumber(thresholdRaw) && thresholdRaw >= 0 && thresholdRaw <= 1) {
      forgettingThreshold = thresholdRaw;
    } else {
      structural.push({
        reason: 'invalid-forgetting-threshold',
        detail: 'forgettingThreshold must be a number in [0, 1]',
      });
    }
  }
  const decayRaw = raw['decay'];
  let decay: boolean | undefined;
  if (decayRaw !== undefined) {
    if (typeof decayRaw === 'boolean') decay = decayRaw;
    else structural.push({ reason: 'invalid-decay', detail: 'decay must be a boolean' });
  }
  const memoriesRaw = raw['memories'];
  if (!Array.isArray(memoriesRaw)) {
    structural.push({ reason: 'invalid-memories', detail: 'memories must be an array' });
  }
  const accessesRaw = raw['accesses'];
  if (accessesRaw !== undefined && !Array.isArray(accessesRaw)) {
    structural.push({ reason: 'invalid-accesses', detail: 'accesses must be an array' });
  }
  if (structural.length > 0) return refused(fileName, structural);

  const memories: MemoryValue[] = [];
  const known = new Map<string, MemoryValue>();
  (memoriesRaw as readonly unknown[]).forEach((entry, index) => {
    const memory = readMemory(entry, index, structural);
    if (memory === undefined) return;
    if (known.has(memory.id)) {
      structural.push({
        reason: 'duplicate-memory-id',
        detail: `memories[${String(index)}].id repeats "${memory.id}"`,
      });
      return;
    }
    known.set(memory.id, memory);
    memories.push(memory);
  });
  if (structural.length > 0) return refused(fileName, structural);

  const accesses: AccessRecord[] = [];
  ((accessesRaw ?? []) as readonly unknown[]).forEach((entry, index) => {
    const access = readAccess(entry, index, new Set(known.keys()), structural);
    if (access !== undefined) accesses.push(access);
  });
  if (structural.length > 0) return refused(fileName, structural);

  const before = memories.map((memory) => ({
    id: memory.id,
    stability: memory.stability,
    difficulty: memory.difficulty,
    lastAccessedAt: memory.lastAccessedAt,
    retrievability: retrievability((now as number) - memory.lastAccessedAt, memory.stability),
  }));
  const store = new Map<string, MemoryValue>(memories.map((memory) => [memory.id, memory]));
  const graph = new MemoryGraph();
  const stats = consolidate(store, graph, accesses, {
    now: now as number,
    ...(forgettingThreshold === undefined ? {} : { forgettingThreshold }),
    ...(decay === undefined ? {} : { decay }),
  });

  const rows: ConsolidationMemoryRow[] = before.map((prior) => {
    const after = store.get(prior.id);
    if (after === undefined) {
      return {
        id: prior.id,
        stabilityBefore: prior.stability,
        difficultyBefore: prior.difficulty,
        lastAccessedBefore: prior.lastAccessedAt,
        retrievabilityBefore: prior.retrievability,
        stabilityAfter: null,
        difficultyAfter: null,
        lastAccessedAfter: null,
        retrievabilityAfter: null,
        forgotten: true,
      };
    }
    return {
      id: prior.id,
      stabilityBefore: prior.stability,
      difficultyBefore: prior.difficulty,
      lastAccessedBefore: prior.lastAccessedAt,
      retrievabilityBefore: prior.retrievability,
      stabilityAfter: after.stability,
      difficultyAfter: after.difficulty,
      lastAccessedAfter: after.lastAccessedAt,
      retrievabilityAfter: retrievability((now as number) - after.lastAccessedAt, after.stability),
      forgotten: false,
    };
  });

  const edges: ConsolidationEdgeRow[] = [];
  const seen = new Set<string>();
  for (const access of accesses) {
    for (const other of access.coactiveWith ?? []) {
      if (other === access.memoryId) continue;
      const key =
        access.memoryId < other
          ? `${access.memoryId}\u0000${other}`
          : `${other}\u0000${access.memoryId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({
        a: access.memoryId,
        b: other,
        weight: graph.edgeWeight(access.memoryId, other),
      });
    }
  }

  return {
    ok: true,
    tenant,
    fileName,
    now: now as number,
    forgettingThreshold: forgettingThreshold ?? null,
    decay: decay ?? true,
    memoryCount: memories.length,
    retained: memories.length - stats.forgotten,
    accessCount: accesses.length,
    strengthened: stats.strengthened,
    forgotten: stats.forgotten,
    decayedEdges: stats.decayedEdges,
    edges,
    memories: rows,
  };
}

/** Decode one uploaded snapshot as UTF-8 JSON and consolidate it for the portal's tenant. */
export function readConsolidation(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): ConsolidationReading {
  if (typeof fileName !== 'string' || fileName.trim() === '') {
    throw new Error('readConsolidation needs a non-blank file name');
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('readConsolidation needs the file bytes as a Uint8Array');
  }
  const resolvedTenant = portalTenant(tenant);
  return consolidationOf(fileName, new TextDecoder('utf-8').decode(bytes), resolvedTenant);
}
