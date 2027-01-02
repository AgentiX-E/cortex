/**
 * The read-only session and proactive views for the portal as closed component trees.
 *
 * ## Read-only, and no decision logic
 *
 * This module reads values the continuity profile already decided: session summaries, open loops
 * and recalled evidence. It never constructs a decision, never calls a store and never picks a
 * winning intention — those live in `cortex-core` and `cortex-memory`. A missing dataset is a gap
 * badge rather than an inference, so a caller can tell "nothing stored" from "nothing found".
 *
 * ## Text never enters the tree
 *
 * Session ids, digests and loop text may be written by a caller and may carry markup characters,
 * which the component catalogue refuses on every string. The tree therefore carries counts, closed
 * status names and bounded identifiers only: a free-form value is shown as itself when it contains
 * no markup character and as a named placeholder otherwise, matching the OKF and upload views.
 */

import { PROACTIVE_INTENTION_STATUSES } from '@agentix-e/cortex-core';
import type { OpenLoop, ProactiveIntentionStatus, SessionSummary } from '@agentix-e/cortex-core';
import type { TreeNode } from './components.js';

/** One recalled evidence row, as the view reads it. Only counts and scores enter the tree. */
export type SessionEvidenceView = {
  readonly sessionId: string;
  readonly ordinal: number;
  readonly score: number;
};

/** The dataset the combined view takes; every part is optional so a missing one degrades. */
export type SessionViewInput = {
  readonly summary?: SessionSummary;
  readonly openLoops?: readonly OpenLoop[];
  readonly evidence?: readonly SessionEvidenceView[];
  readonly degraded?: boolean;
};

const UNSAFE_TEXT = /[<>]/;
const HEX = /^[0-9a-f]+$/;

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'instrument' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

function safeId(value: string, placeholder: string): string {
  return value === '' ? placeholder : UNSAFE_TEXT.test(value) ? placeholder : value;
}

function safeDigest(digest: string): string {
  if (digest === '') return 'missing digest';
  return HEX.test(digest) ? digest.slice(0, 8) : 'unprintable digest';
}

function statusCounts(loops: readonly OpenLoop[]): Record<ProactiveIntentionStatus, number> {
  const counts = {} as Record<ProactiveIntentionStatus, number>;
  for (const status of PROACTIVE_INTENTION_STATUSES) counts[status] = 0;
  for (const loop of loops) {
    if (!PROACTIVE_INTENTION_STATUSES.includes(loop.status)) continue;
    counts[loop.status] += 1;
  }
  return counts;
}

/**
 * The session list tree: one badge per summary in the given order carrying its identifier and
 * turn count, plus a gap badge when the caller has no summaries at all.
 */
export function sessionListComponent(summaries: readonly SessionSummary[] | undefined): TreeNode {
  const children: TreeNode[] = [];
  if (summaries === undefined || summaries.length === 0) {
    children.push(badge('no sessions', 'gap'));
  } else {
    for (const summary of summaries) {
      const id = safeId(summary.sessionId, 'unnamed session');
      children.push(badge(`${id} · ${String(summary.turns)} turns`, 'product'));
    }
  }
  return { kind: 'panel', props: { title: 'Sessions' }, children };
}

/**
 * The summary tree for one session. Without a summary the tree says so; with one it reports the
 * stored counts and the digest prefix, never the summary text itself.
 */
export function sessionSummaryComponent(summary: SessionSummary | undefined): TreeNode {
  const children: TreeNode[] = [];
  if (summary === undefined) {
    children.push(badge('no summary', 'gap'));
  } else {
    children.push(metric('session', safeId(summary.sessionId, 'unnamed session')));
    children.push(metric('turns', String(summary.turns)));
    children.push(metric('last ordinal', String(summary.lastOrdinal)));
    children.push(metric('characters', String(summary.text.length)));
    children.push(metric('open loops', String(summary.openLoopIds.length)));
    children.push(metric('skills', String(summary.skillIds.length)));
    children.push(metric('digest', safeDigest(summary.digest)));
    if (summary.turns === 0) {
      children.push(badge('empty session', 'gap'));
    } else {
      children.push(badge(`${String(summary.turns)} turns`, 'product'));
    }
    if (summary.openLoopIds.length > 0) {
      children.push(badge(`${String(summary.openLoopIds.length)} open loops`, 'instrument'));
    }
  }
  return { kind: 'panel', props: { title: 'Session summary' }, children };
}

/**
 * The proactive state tree: counts by status from the given loops, with the open working set
 * (`open` and `armed`) reported first. No loops is a gap, not an empty success.
 */
export function proactiveStateComponent(loops: readonly OpenLoop[] | undefined): TreeNode {
  const children: TreeNode[] = [];
  if (loops === undefined || loops.length === 0) {
    children.push(badge('no open loops', 'gap'));
    children.push(metric('open loops', '0'));
  } else {
    const counts = statusCounts(loops);
    const working = counts.open + counts.armed;
    children.push(metric('open loops', String(working)));
    children.push(metric('spoken', String(counts.spoken)));
    children.push(metric('resolved', String(counts.resolved)));
    if (working === 0) {
      children.push(badge('no open loops', 'gap'));
    } else {
      children.push(badge(`${String(working)} open`, 'product'));
    }
    if (counts.armed > 0) {
      children.push(badge(`${String(counts.armed)} armed`, 'instrument'));
    }
  }
  return { kind: 'panel', props: { title: 'Proactive memory' }, children };
}

/**
 * The combined read-only session view: degradation flag, summary, evidence count and open loop
 * panel. Missing evidence is a gap badge rather than an empty list.
 */
export function sessionViewComponent(input: SessionViewInput = {}): TreeNode {
  const children: TreeNode[] = [];
  if (input.degraded === true) {
    children.push(badge('degraded to session', 'gap'));
  }
  const summary = sessionSummaryComponent(input.summary);
  children.push(summary);
  if (input.evidence === undefined || input.evidence.length === 0) {
    children.push(badge('no evidence', 'gap'));
  } else {
    const sessions = new Set(input.evidence.map((entry) => entry.sessionId));
    children.push(metric('evidence turns', String(input.evidence.length)));
    children.push(metric('evidence sessions', String(sessions.size)));
    children.push(
      metric(
        'top score',
        input.evidence.reduce((top, entry) => Math.max(top, entry.score), 0).toFixed(2),
      ),
    );
    children.push(badge(`${String(input.evidence.length)} evidence turns`, 'product'));
  }
  children.push(proactiveStateComponent(input.openLoops));
  return { kind: 'panel', props: { title: 'Session continuity' }, children };
}
