/**
 * The session panel: a recomputed session summary and the read-only continuity view of one
 * posted transcript.
 *
 * ## Why recompute instead of read
 *
 * `summarizeSession` is deterministic over the turns and the character budget, so the portal can
 * take a transcript straight from a form and derive the summary, digest and open-loop references
 * without a store. Posting the same lines always yields the same digest, which is what makes the
 * panel evidence rather than a rendering of something trusted.
 *
 * ## Lines and named refusals
 *
 * Each input is a small line format — `role | text` for turns, `status | text` for open loops,
 * `session id | ordinal | score` for recalled evidence — and every malformed line is refused by
 * name with its 1-based line number. A refusal is a value (`ok: false`), not an exception, so the
 * route maps it to one 400 without a catch-all branch.
 */

import {
  PROACTIVE_INTENTION_STATUSES,
  normalizeSessionId,
  proactiveDigest,
  summarizeSession,
} from '@agentix-e/cortex-core';
import type {
  OpenLoop,
  ProactiveIntentionStatus,
  SessionSummary,
  SummaryTurn,
} from '@agentix-e/cortex-core';
import type { SessionEvidenceView } from './session-view.js';

/** The posted lines and the one flag the combined view reads. */
export type SessionPanelInput = {
  readonly sessionId: string;
  readonly turnsText: string;
  readonly loopsText?: string;
  readonly evidenceText?: string;
  readonly degraded?: boolean;
};

/** The recomputed summary plus the read-only datasets the view renders. */
export type SessionPanel = {
  readonly sessionId: string;
  readonly loops: readonly OpenLoop[];
  readonly evidence: readonly SessionEvidenceView[];
  readonly summary: SessionSummary;
  readonly degraded: boolean;
};

/** A named refusal or the complete panel. */
export type SessionPanelResult =
  | { readonly ok: true; readonly panel: SessionPanel }
  | { readonly ok: false; readonly reason: string };

const DEFAULT_SESSION_ID = 'session-1';

type RawLine = { readonly line: string; readonly number: number };

function nonBlankLines(text: string): RawLine[] {
  const out: RawLine[] = [];
  for (const [index, value] of text.split(/\r?\n/u).entries()) {
    const line = value.trim();
    if (line !== '') out.push({ line, number: index + 1 });
  }
  return out;
}

function splitOnce(line: string): { left: string; right: string } | undefined {
  const at = line.indexOf('|');
  if (at < 0) return undefined;
  const left = line.slice(0, at).trim();
  const right = line.slice(at + 1).trim();
  if (left === '' || right === '') return undefined;
  return { left, right };
}

function parseTurns(text: string): { turns: SummaryTurn[] } | { reason: string } {
  const turns: SummaryTurn[] = [];
  for (const { line, number } of nonBlankLines(text)) {
    const parts = splitOnce(line);
    if (parts === undefined) return { reason: `turn line ${number} needs "role | text"` };
    const ordinal = turns.length;
    turns.push({ ordinal, role: parts.left, text: parts.right, at: ordinal });
  }
  if (turns.length === 0) return { reason: 'the session panel needs at least one turn line' };
  return { turns };
}

function parseLoops(sessionId: string, text: string): { loops: OpenLoop[] } | { reason: string } {
  const loops: OpenLoop[] = [];
  for (const { line, number } of nonBlankLines(text)) {
    const parts = splitOnce(line);
    if (parts === undefined) return { reason: `loop line ${number} needs "status | text"` };
    if (!(PROACTIVE_INTENTION_STATUSES as readonly string[]).includes(parts.left)) {
      return {
        reason: `loop line ${number} has unknown status "${parts.left}" (expected ${PROACTIVE_INTENTION_STATUSES.join(', ')})`,
      };
    }
    loops.push({
      id: `loop-${String(loops.length + 1)}`,
      sessionId,
      text: parts.right,
      targets: [],
      status: parts.left as ProactiveIntentionStatus,
      createdAt: 0,
      digest: proactiveDigest({ sessionId, text: parts.right }),
    });
  }
  return { loops };
}

function parseEvidence(text: string): { evidence: SessionEvidenceView[] } | { reason: string } {
  const evidence: SessionEvidenceView[] = [];
  for (const { line, number } of nonBlankLines(text)) {
    const parts = line.split('|').map((part) => part.trim());
    if (parts.length !== 3 || parts.some((part) => part === '')) {
      return { reason: `evidence line ${number} needs "session id | ordinal | score"` };
    }
    const ordinal = Number(parts[1]);
    if (!Number.isInteger(ordinal) || ordinal < 0) {
      return { reason: `evidence line ${number} ordinal must be a non-negative integer` };
    }
    const score = Number(parts[2]);
    if (!Number.isFinite(score)) {
      return { reason: `evidence line ${number} score must be a finite number` };
    }
    evidence.push({ sessionId: parts[0] as string, ordinal, score });
  }
  return { evidence };
}

/**
 * Parse the posted lines and recompute the session summary.
 *
 * The session id is normalised first, so a refused id never reaches the line parsers; a blank id
 * falls back to the form's default `session-1`. Every refusal carries the reason the page shows.
 */
export function readSessionPanel(input: SessionPanelInput): SessionPanelResult {
  const trimmed = input.sessionId.trim();
  let sessionId: string;
  try {
    sessionId = normalizeSessionId(trimmed === '' ? DEFAULT_SESSION_ID : trimmed);
  } catch (error) {
    return { ok: false, reason: `session id refused: ${(error as Error).message}` };
  }
  const turns = parseTurns(input.turnsText);
  if (!('turns' in turns)) return { ok: false, reason: turns.reason };
  const loops = parseLoops(sessionId, input.loopsText ?? '');
  if (!('loops' in loops)) return { ok: false, reason: loops.reason };
  const evidence = parseEvidence(input.evidenceText ?? '');
  if (!('evidence' in evidence)) return { ok: false, reason: evidence.reason };
  const summary = summarizeSession(turns.turns, {
    sessionId,
    openLoopIds: loops.loops.map((loop) => loop.id),
    skillIds: [],
  });
  return {
    ok: true,
    panel: {
      sessionId,
      loops: loops.loops,
      evidence: evidence.evidence,
      summary,
      degraded: input.degraded === true,
    },
  };
}
