/**
 * Skill provenance: the memory side of the R2S / S2S / SkillOpt artifact flow.
 *
 * ## What lives here and what does not
 *
 * An artifact written by a skill pipeline becomes a memory node carrying a `SkillProvenance`:
 * which artifact, which kind, which sessions and skills it came from, its digest, and an optional
 * opaque `environmentKey`. Outcomes of using a skill are recorded per session, and the traces
 * aggregate them so a host's held-out gate can read them. Validation, repair, approval and
 * environment materialisation all stay outside cortex; this module stores strings and records
 * them, and it validates only the environment key's shape (64 lowercase hex characters).
 */

import {
  PROACTIVE_TABLES,
  SKILL_PROVENANCE_KINDS,
  isEnvironmentKey,
  normalizeSessionId,
} from '@agentix-e/cortex-core';
import type { SkillProvenanceKind, Storage } from '@agentix-e/cortex-core';
import {
  SESSION_STORE_SCHEMA,
  compareText,
  ensureTable,
  readRows,
  requireTable,
} from '../proactive/table.js';
import { SessionStoreError } from './errors.js';

/** The outcome of one use of a skill in a session. */
export type SkillOutcome = 'ok' | 'failed' | 'partial';

/** Every outcome, closed. */
export const SKILL_OUTCOMES: readonly SkillOutcome[] = Object.freeze(['ok', 'failed', 'partial']);

/** What a caller offers to `rememberArtifact`. */
export type SkillArtifactInput = {
  readonly artifactId: string;
  readonly kind: SkillProvenanceKind;
  readonly skillId?: string;
  readonly sessionIds: readonly string[];
  readonly text: string;
  readonly digest: string;
  readonly environmentKey?: string;
};

/** A stored artifact node with its provenance. */
export type SkillArtifactRecord = {
  readonly record: 'artifact';
  readonly artifactId: string;
  readonly kind: SkillProvenanceKind;
  readonly sessionIds: readonly string[];
  readonly text: string;
  readonly digest: string;
  readonly recordedAt: number;
  readonly skillId?: string;
  readonly environmentKey?: string;
};

/** One recorded outcome row. */
export type SkillOutcomeRecord = {
  readonly record: 'outcome';
  readonly skillId: string;
  readonly sessionId: string;
  readonly outcome: SkillOutcome;
  readonly at: number;
};

/** The outcomes of one skill in one session, in time order. */
export type SkillTrace = {
  readonly skillId: string;
  readonly sessionId: string;
  readonly outcomes: readonly SkillOutcome[];
  readonly firstAt: number;
  readonly lastAt: number;
};

export interface SkillProvenanceStore {
  ensureTables(): Promise<void>;
  rememberArtifact(input: SkillArtifactInput): Promise<SkillArtifactRecord>;
  recordSkillOutcome(input: {
    skillId: string;
    sessionId: string;
    outcome: SkillOutcome;
    at: number;
  }): Promise<SkillOutcomeRecord>;
  skillTraces(input: { skillId: string; since?: number }): Promise<SkillTrace[]>;
  artifacts(input?: { skillId?: string; environmentKey?: string }): Promise<SkillArtifactRecord[]>;
}

/** Create the skill provenance store over an injected `Storage`. */
export function createSkillProvenanceStore(options: {
  store: Storage;
  now: () => number;
}): SkillProvenanceStore {
  const { store } = options;
  const table = PROACTIVE_TABLES.skillProvenance;
  const fail = (message: string): Error => new SessionStoreError(message);

  const ensureTables = async (): Promise<void> => {
    await ensureTable(store, table, SESSION_STORE_SCHEMA, fail);
  };

  const rememberArtifact = async (input: SkillArtifactInput): Promise<SkillArtifactRecord> => {
    const artifactId = input.artifactId.trim();
    if (artifactId === '') throw new SessionStoreError('skill artifact id must not be blank');
    if (!SKILL_PROVENANCE_KINDS.includes(input.kind)) {
      throw new SessionStoreError(
        `skill artifact kind "${String(input.kind)}" is not one of ${SKILL_PROVENANCE_KINDS.join('|')}`,
      );
    }
    if (input.sessionIds.length === 0 || input.sessionIds.some((id) => id.trim() === '')) {
      throw new SessionStoreError('skill artifact needs at least one non-blank session id');
    }
    if (input.digest.trim() === '') {
      throw new SessionStoreError('skill artifact digest must not be blank');
    }
    if (input.environmentKey !== undefined && !isEnvironmentKey(input.environmentKey)) {
      throw new SessionStoreError(
        `skill provenance environmentKey must be 64 lowercase hex characters, got "${input.environmentKey}"`,
      );
    }
    const sessionIds = input.sessionIds.map((id) => normalizeSessionId(id));
    await requireTable(store, table, fail);
    const record: SkillArtifactRecord = {
      record: 'artifact',
      artifactId,
      kind: input.kind,
      sessionIds,
      text: input.text,
      digest: input.digest,
      recordedAt: options.now(),
      ...(input.skillId === undefined ? {} : { skillId: input.skillId }),
      ...(input.environmentKey === undefined ? {} : { environmentKey: input.environmentKey }),
    };
    await store.put(table, `artifact:${artifactId}`, record);
    return record;
  };

  const recordSkillOutcome = async (input: {
    skillId: string;
    sessionId: string;
    outcome: SkillOutcome;
    at: number;
  }): Promise<SkillOutcomeRecord> => {
    if (!SKILL_OUTCOMES.includes(input.outcome)) {
      throw new SessionStoreError(
        `skill outcome "${String(input.outcome)}" is not one of ${SKILL_OUTCOMES.join('|')}`,
      );
    }
    if (input.skillId.trim() === '' || input.sessionId.trim() === '') {
      throw new SessionStoreError('skill outcome needs a non-blank skillId and sessionId');
    }
    const sessionId = normalizeSessionId(input.sessionId);
    await requireTable(store, table, fail);
    const record: SkillOutcomeRecord = {
      record: 'outcome',
      skillId: input.skillId,
      sessionId,
      outcome: input.outcome,
      at: input.at,
    };
    const key = `outcome:${input.skillId}:${sessionId}:${String(input.at)}`;
    await store.put(table, key, record);
    return record;
  };

  const rows = async (): Promise<(SkillArtifactRecord | SkillOutcomeRecord)[]> => {
    await requireTable(store, table, fail);
    return readRows<SkillArtifactRecord | SkillOutcomeRecord>(store, table);
  };

  const skillTraces = async (input: { skillId: string; since?: number }): Promise<SkillTrace[]> => {
    const all = await rows();
    const outcomes = all.filter(
      (row): row is SkillOutcomeRecord =>
        row.record === 'outcome' &&
        row.skillId === input.skillId &&
        (input.since === undefined || row.at >= input.since),
    );
    outcomes.sort((a, b) => a.at - b.at || compareText(a.sessionId, b.sessionId));

    const bySession = new Map<string, SkillOutcomeRecord[]>();
    for (const row of outcomes) {
      const existing = bySession.get(row.sessionId);
      if (existing === undefined) bySession.set(row.sessionId, [row]);
      else existing.push(row);
    }
    return [...bySession.entries()]
      .map(([sessionId, list]) => ({
        skillId: input.skillId,
        sessionId,
        outcomes: list.map((row) => row.outcome),
        firstAt: (list[0] as SkillOutcomeRecord).at,
        lastAt: (list[list.length - 1] as SkillOutcomeRecord).at,
      }))
      .sort((a, b) => compareText(a.sessionId, b.sessionId));
  };

  const artifacts = async (
    input: {
      skillId?: string;
      environmentKey?: string;
    } = {},
  ): Promise<SkillArtifactRecord[]> => {
    const all = await rows();
    return all
      .filter((row): row is SkillArtifactRecord => {
        if (row.record !== 'artifact') return false;
        if (input.skillId !== undefined && row.skillId !== input.skillId) return false;
        if (input.environmentKey !== undefined && row.environmentKey !== input.environmentKey) {
          return false;
        }
        return true;
      })
      .sort((a, b) => compareText(a.artifactId, b.artifactId));
  };

  return { ensureTables, rememberArtifact, recordSkillOutcome, skillTraces, artifacts };
}
