/**
 * The extractive session summary: deterministic, recomputable, and bounded.
 *
 * ## Why no model
 *
 * The summary is stored with a digest over the turns it was computed from; any reader can recompute
 * it from the stored turns and compare. A model-written summary cannot satisfy that property, so
 * this profile extracts instead: the first sentence of the earliest turn, the last sentence of the
 * latest turn, and any sentence that carries a promise cue. The same turns and the same character
 * budget always produce the same bytes.
 *
 * ## Bounding without losing the ends
 *
 * A summary is clipped to `summaryChars` (default 1,200). When the full composition does not fit,
 * the opening and closing sentences are kept — clipping the middle or dropping the tail would make
 * the summary start well and end in a sentence fragment. When the two ends alone exceed the budget,
 * each keeps half the room and an ellipsis marks the cut. Promise sentences fill the remaining
 * middle space in source order.
 */

import { sha256Hex } from '../cache/sha256.js';
import { SESSION_SUMMARY_SCHEMA } from './types.js';
import type { SessionSummary } from './types.js';

/** One turn as the summary reads it. `role` is the speaker role string. */
export type SummaryTurn = {
  readonly ordinal: number;
  readonly role: string;
  readonly text: string;
  readonly at: number;
};

/** Options for {@link summarizeSession}. Only `summaryChars` is required to have a default. */
export type SummarizeOptions = {
  readonly summaryChars?: number;
  readonly sessionId?: string;
  readonly owner?: string;
  readonly openLoopIds?: readonly string[];
  readonly skillIds?: readonly string[];
};

/** The default character budget of a summary text. */
export const DEFAULT_SUMMARY_CHARS = 1200;

/** Sentences that carry an unresolved promise (English cues plus the common Chinese ones). */
const PROMISE_CUE =
  /\b(will|todo|to-do|later|follow[\s-]?up|remember to|remind|promise|pending|next step|not yet)\b|待办|稍后|记得|后续|未完成|下次/iu;

const SEPARATOR = ' | ';
const ELLIPSIS = ' … ';

function normalized(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function sentencesOf(text: string): string[] {
  const textNormalized = normalized(text);
  if (textNormalized === '') return [];
  return textNormalized
    .split(/(?<=[.!?。！？;；])\s*/u)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

function composeSummary(
  opening: string,
  promises: readonly string[],
  closing: string,
  max: number,
): string {
  const ordered: string[] = [];
  for (const sentence of [opening, ...promises, closing]) {
    if (sentence === '' || ordered.includes(sentence)) continue;
    ordered.push(sentence);
  }
  if (ordered.length === 0) return '';
  const joined = ordered.join(SEPARATOR);
  if (joined.length <= max) return joined;

  if (closing === '' || closing === opening) return opening.slice(0, max);
  if (opening.length + SEPARATOR.length + closing.length > max) {
    const room = max - ELLIPSIS.length;
    if (room <= 0) return opening.slice(0, max);
    const headLength = Math.ceil(room / 2);
    const tailLength = room - headLength;
    return `${opening.slice(0, headLength)}${ELLIPSIS}${closing.slice(closing.length - tailLength)}`;
  }

  const middle: string[] = [];
  let used = opening.length + SEPARATOR.length + closing.length;
  for (const sentence of promises) {
    if (sentence === opening || sentence === closing) continue;
    const cost = SEPARATOR.length + sentence.length;
    if (used + cost > max) continue;
    middle.push(sentence);
    used += cost;
  }
  return [opening, ...middle, closing].join(SEPARATOR);
}

function summaryText(orderedTurns: readonly SummaryTurn[], max: number): string {
  const first = orderedTurns[0] as SummaryTurn;
  const last = orderedTurns[orderedTurns.length - 1] as SummaryTurn;
  const firstParts = sentencesOf(first.text);
  const lastParts = sentencesOf(last.text);
  const opening = firstParts[0] ?? normalized(first.text);
  const closing = lastParts[lastParts.length - 1] ?? normalized(last.text);

  const promises: string[] = [];
  for (const turn of orderedTurns) {
    for (const sentence of sentencesOf(turn.text)) {
      if (PROMISE_CUE.test(sentence) && !promises.includes(sentence)) promises.push(sentence);
    }
  }
  return composeSummary(opening, promises, closing, max);
}

/** The character budget, defaulted and floored. A non-positive or non-finite request falls back. */
function budgetOf(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested) || requested < 1) {
    return DEFAULT_SUMMARY_CHARS;
  }
  return Math.floor(requested);
}

/** Summarise a session's turns. Pure and deterministic: same turns and budget, same summary. */
export function summarizeSession(
  turns: readonly SummaryTurn[],
  options: SummarizeOptions = {},
): SessionSummary {
  const max = budgetOf(options.summaryChars);
  const sessionId = options.sessionId ?? '';
  const ordered = [...turns].sort((a, b) => a.ordinal - b.ordinal);
  const canonicalTurns = ordered.map((turn) => [
    turn.ordinal,
    turn.role,
    normalized(turn.text),
    turn.at,
  ]);
  const digest = sha256Hex(
    JSON.stringify({
      v: SESSION_SUMMARY_SCHEMA,
      sessionId,
      summaryChars: max,
      turns: canonicalTurns,
    }),
  );
  const base = {
    sessionId,
    ...(options.owner === undefined ? {} : { owner: options.owner }),
    turns: ordered.length,
    digest,
    openLoopIds: [...(options.openLoopIds ?? [])],
    skillIds: [...(options.skillIds ?? [])],
  };

  if (ordered.length === 0) {
    return { ...base, lastOrdinal: 0, startedAt: 0, updatedAt: 0, text: '' };
  }

  const first = ordered[0] as SummaryTurn;
  const last = ordered[ordered.length - 1] as SummaryTurn;
  let startedAt = first.at;
  let updatedAt = first.at;
  for (const turn of ordered) {
    if (turn.at < startedAt) startedAt = turn.at;
    if (turn.at > updatedAt) updatedAt = turn.at;
  }
  return {
    ...base,
    lastOrdinal: last.ordinal,
    startedAt,
    updatedAt,
    text: summaryText(ordered, max),
  };
}
