/**
 * What the prompt says when no relevance signal ordered the evidence.
 *
 * ## The defect this file is written against
 *
 * `chooseEvidence` has four selections and only one of them is not a retrieval: with no `relevanceFor`,
 * the room is spent on a prefix of the **arrival order**, character for character. Every prompt built that
 * way is then indistinguishable, from the model's side, from one where the turns were chosen because they
 * were relevant -- the block simply lists turns, and the instruction above it says to answer from them.
 *
 * That is a fact about the prompt that the prompt does not state. It is not a rare state either: the
 * `minimal` assembly profile has no ranking at all, and a caller who builds `CortexMemory` directly can
 * leave `relevanceFor` unset. The engine's own artifact counts the case (`windowComposition.offered` is
 * `0` on one of the 121 multi-session questions of run `46416614554`), so the product must be able to say
 * the same thing to the reader that the artifact says to us.
 *
 * ## Why the note is conditional rather than always present
 *
 * Because on the three selections that **are** retrievals the sentence would be false. A note that is
 * printed on both sides of the condition is not a statement about the evidence; it is decoration, and a
 * reader that learns to skip it has learned nothing. The tests below assert both sides, and the negative
 * side is the load-bearing one: a relevance-ordered prompt must not grow a byte.
 *
 * ## Why the note yields rather than the evidence
 *
 * The section states a fact about the block below it, so it is worth exactly what the block is worth. When
 * the room cannot hold both, the block wins: a prompt that says "these turns arrived in order" above no
 * turns is a sentence about nothing, and it would have spent the room that the answer needed. This is the
 * rule `fitToBudget` already applies to the session note, and `branch-coverage.test.ts` measured the cost
 * of getting it wrong there -- a 353-character room delivered no evidence at all.
 */
import { describe, expect, it } from 'vitest';
import type { LLM } from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

import { admitTurns } from '../admission.js';
import { admitSessions } from '../sessionize.js';
import { assembleMemory } from '../assemble.js';
import { buildPrompt, buildSessionPrompt } from '../prompt.js';

const NOW = 1_700_000_000_000;

/** The shortest phrase that can only come from the arrival note. */
const MARKER = 'in the order it arrived';

function turnsOf(texts: readonly string[]) {
  return admitTurns(texts, { now: NOW, threshold: 0 });
}

describe('an unsignalled prompt says where its evidence came from', () => {
  it('prints the note when no relevance signal ordered the turns', () => {
    const prompt = buildPrompt('How many?', turnsOf(['alpha', 'beta']), 'extractive', {
      maxChars: 4_000,
      arrivalNote: true,
    });

    expect(prompt.prompt).toContain(MARKER);
    // Above the evidence, not after it: a statement about a block is read before the block.
    expect(prompt.prompt.indexOf(MARKER)).toBeLessThan(prompt.prompt.indexOf('alpha'));
  });

  it('prints it on the session route too, which is where the artifact counted the case', () => {
    const sessions = admitSessions([['alpha'], ['beta']], { now: NOW, threshold: 0 });

    const prompt = buildSessionPrompt('How many?', sessions, {
      maxChars: 8_000,
      arrivalNote: true,
    });

    expect(prompt.prompt).toContain(MARKER);
    expect(prompt.prompt.indexOf(MARKER)).toBeLessThan(prompt.prompt.indexOf('alpha'));
  });

  it('does not print it when a relevance signal ordered the turns', () => {
    // Every turn scoring the same is still a **selection by relevance**: `selectByRelevance` sorts on the
    // number and breaks ties by arrival, so the room is spent on a ranked order and the sentence would be
    // false. This is the case the registered arm is in.
    const prompt = buildPrompt('How many?', turnsOf(['alpha', 'beta']), 'extractive', {
      maxChars: 4_000,
      relevanceFor: () => 0.5,
      arrivalNote: true,
    });

    expect(prompt.prompt).not.toContain(MARKER);
  });

  it('says nothing when the room bought no evidence', () => {
    // A note about a block that is not there is a false statement about the prompt it sits in, which is
    // the rule `fitToBudget` states for the session note. The check is on the marker rather than on the
    // length, so a prompt carrying only the instruction and the question still passes.
    const prompt = buildPrompt('How many?', turnsOf(['alpha', 'beta']), 'extractive', {
      maxChars: 40,
      arrivalNote: true,
    });

    expect(prompt.evidenceChars).toBe(0);
    expect(prompt.prompt).not.toContain(MARKER);
  });

  it('releases the note rather than the only turn that fits', () => {
    // The room is sized from a prompt built with the note suppressed, then handed to a builder that would
    // buy it: whatever the room is, evidence must survive. This is the failure `branch-coverage.test.ts`
    // records for the session note, restated on this one so the two cannot drift.
    const texts = ['alpha', 'beta'];
    const withoutNote = buildPrompt('q', turnsOf(texts), 'extractive', {
      maxChars: 400,
      arrivalNote: false,
    });

    // One character less than the prompt that carried both turns and no note: the note no longer fits, and
    // the evidence it would have displaced must still be there.
    const room = withoutNote.prompt.length - 1;
    const squeezed = buildPrompt('q', turnsOf(texts), 'extractive', {
      maxChars: room,
      arrivalNote: true,
    });

    expect(squeezed.evidenceChars).toBeGreaterThan(0);
    expect(squeezed.prompt).not.toContain(MARKER);
  });

  it('restores the previous bytes when a caller turns it off', () => {
    // The switch is what keeps every archived prompt reproducible. `arrivalNote: false` has to be the old
    // prompt exactly, not merely a prompt without the sentence: the separator the note needed would
    // otherwise survive as a doubled blank line.
    const turns = turnsOf(['alpha', 'beta']);
    const off = buildPrompt('How many?', turns, 'extractive', {
      maxChars: 4_000,
      arrivalNote: false,
    });

    expect(off.prompt).not.toContain(MARKER);
    expect(off.prompt).toBe(
      buildPrompt('How many?', turns, 'extractive', { maxChars: 4_000, arrivalNote: false }).prompt,
    );
    // And the evidence itself is untouched by the switch: same characters, same room.
    expect(off.evidenceChars).toBe(
      buildPrompt('How many?', turns, 'extractive', { maxChars: 4_000 }).evidenceChars,
    );
  });

  it('prints the note exactly once', () => {
    const prompt = buildPrompt('How many?', turnsOf(['alpha', 'beta']), 'extractive', {
      maxChars: 4_000,
      arrivalNote: true,
    });

    expect(prompt.prompt.split(MARKER).length - 1).toBe(1);
  });
});

/**
 * The reach, walked through the public entry.
 *
 * Requirement ⑯'s half that a unit test cannot cover: the option exists on `CortexMemory`, so a customer
 * reaching the product through `assembleMemory` has to be able to see the sentence -- and a caller naming
 * `arrivalNote: false` has to get the previous bytes back. The `minimal` profile is the case that matters
 * here: it is the profile defined by having no ranking, so it is the one where every prompt carries the
 * claim.
 */
describe('the composition root reaches the sentence', () => {
  const SESSIONS = [
    ['[2023/05/21] user: I bought a bike.'],
    ['[2023/06/02] user: I bought another bike.'],
  ];

  function recordingLlm(seen: string[]): LLM {
    return {
      async complete(prompt: string) {
        seen.push(prompt);
        return '2';
      },
    } as unknown as LLM;
  }

  it('prints the claim through assembleMemory, and omits it when the caller says so', async () => {
    const seen: string[] = [];
    const shipped = assembleMemory({
      llm: recordingLlm(seen),
      now: NOW,
      storage: new SqliteStorage(),
      profile: 'minimal',
    });
    await shipped.memory.answerSessions('How many bikes do I own?', SESSIONS);
    expect(seen[0]).toContain(MARKER);

    const replayed: string[] = [];
    const archived = assembleMemory({
      llm: recordingLlm(replayed),
      now: NOW,
      storage: new SqliteStorage(),
      profile: 'minimal',
      arrivalNote: false,
    });
    await archived.memory.answerSessions('How many bikes do I own?', SESSIONS);
    expect(replayed[0]).not.toContain(MARKER);
  });
});
