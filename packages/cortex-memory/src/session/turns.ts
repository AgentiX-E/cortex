/**
 * Turn rows to admitted turns: the shape `cortex-memory`'s budget functions take.
 *
 * `selectTurnsWithinBudget` and `selectSessionBudget` operate on `AdmittedSession` values whose
 * turns are `AdmittedTurn` (`MemoryValue & { ordinal }`). The session window and the cross-session
 * view both hand stored turns to those functions, so the conversion lives here once instead of
 * being spelled twice with two chances to disagree about the ordinal or the identity.
 *
 * The ordinal is the position in the passed list — which is what `CortexMemory.search` reports back
 * as `hit.turn` when it ranks a flat context — so a scored hit lines up with the row it scored.
 */

import { createMemory } from '@agentix-e/cortex-core';
import type { AdmittedTurn } from '../admission.js';
import type { SessionTurnRow } from './session-registry.js';

/** Build the admitted-turn shape from stored turn rows, keeping the row order. */
export function admittedTurnsOf(turns: readonly SessionTurnRow[]): AdmittedTurn[] {
  return turns.map((turn, index) => ({
    ...createMemory({
      id: `turn-${turn.sessionId}-${String(turn.ordinal)}`,
      content: turn.text,
      createdAt: turn.at,
      lastAccessedAt: turn.at,
      source: 'unknown',
      sourceTrust: 0.5,
      type: 'episodic',
    }),
    ordinal: index,
  }));
}
