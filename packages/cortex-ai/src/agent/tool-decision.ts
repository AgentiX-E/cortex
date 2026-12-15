/**
 * Reading a model's reply as a tool decision.
 *
 * The policy is `parseDecision`'s, because the reader population is the same: recover what is
 * unambiguous, keep the last recognised decision when a reasoning model echoes examples first, and
 * report a truncated tail or an unknown action as `unparsed` rather than guessing. The shared JSON
 * scanner lives in `reply.ts`.
 */
import { endsWithTruncatedAction, objectSlices, parseObject } from './reply.js';
import type { ToolDecision } from './tool-types.js';

/** The one reply record, as a decision. */
function toolDecisionFromRecord(record: Record<string, unknown>): ToolDecision {
  const action = record['action'];
  if (action === 'done') return { action: 'done' };
  if (action === 'call') {
    const tool = record['tool'];
    if (typeof tool !== 'string' || tool.trim() === '') {
      return { action: 'unparsed', reason: 'call-without-tool' };
    }
    const rawArguments = record['arguments'];
    if (rawArguments === undefined) {
      return { action: 'call', tool: tool.trim(), arguments: Object.freeze({}) };
    }
    if (rawArguments === null || typeof rawArguments !== 'object' || Array.isArray(rawArguments)) {
      return { action: 'unparsed', reason: 'invalid-arguments' };
    }
    return {
      action: 'call',
      tool: tool.trim(),
      arguments: Object.freeze({ ...(rawArguments as Record<string, unknown>) }),
    };
  }
  return { action: 'unparsed', reason: `unknown-action:${String(action)}` };
}

/**
 * Read one reply as a tool decision.
 *
 * The policy matches `parseDecision`: recover what is unambiguous (fence, preamble, trailing
 * comma, typographic quotes), keep the **last** recognised decision when a reasoning model echoes
 * the example shapes first, and report a truncated tail or an unknown action as `unparsed` rather
 * than guessing. Never throws.
 */
export function parseToolDecision(raw: string): ToolDecision {
  if (endsWithTruncatedAction(raw)) {
    return { action: 'unparsed', reason: 'not-json' };
  }
  let lastDecision: ToolDecision | undefined;
  let lastUnknown: ToolDecision | undefined;
  for (const slice of objectSlices(raw)) {
    const record = parseObject(slice);
    if (record === undefined) continue;
    const decision = toolDecisionFromRecord(record);
    if (decision.action === 'unparsed') {
      lastUnknown = decision;
    } else {
      lastDecision = decision;
    }
  }
  return lastDecision ?? lastUnknown ?? { action: 'unparsed', reason: 'not-json' };
}
