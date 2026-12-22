/**
 * The identity sequence behind the published ranking.
 *
 * `AssembledPrompt.ranking` carries turn **texts**. A corpus can repeat a turn verbatim -- the index
 * keeps one entry per text while the selection scores every turn it was handed -- so two different
 * turns can occupy two ranked positions with the same text. A digest over `ranking` alone therefore
 * cannot separate two corpora whose only difference is *which* copy of a repeated text ranked where,
 * which is the one distinction a tie-break exists to make reproducible.
 *
 * `rankingIds` is the index-aligned identity sequence that closes that gap. The tests below pin the
 * three properties the determinism contract reads:
 *
 * 1. the pair is aligned: `rankingIds[i]` is the id of the turn `ranking[i]` came from;
 * 2. the same corpus twice yields the same identity digest;
 * 3. stripping the ids collapses the digest when two candidates share a text -- the negative control
 *    that shows the ids are load-bearing, so an implementation that dropped them would go red.
 */
import { describe, expect, it } from 'vitest';

import { buildPrompt, formatEvidence } from '../prompt.js';
import type { AdmittedTurn } from '../admission.js';
import { digestOfText } from '../envelope.js';

const QUESTION = 'Q?';

function turn(content: string, ordinal: number, id = `t${ordinal}`): AdmittedTurn {
  return { id, content, ordinal } as unknown as AdmittedTurn;
}

/** A budget that leaves exactly `room` characters for the evidence section, from the measured prompt. */
function budgetForRoom(turns: readonly AdmittedTurn[], room: number): number {
  const full = buildPrompt(QUESTION, turns, 'extractive').prompt;
  const evidence = formatEvidence(turns);
  return full.length - (evidence.length - room);
}

/** The digest a reader of the ranking would take: `(id, text)` per ranked position, in order. */
function identityDigest(
  assembled: ReturnType<typeof buildPrompt>,
  options: { withIds: boolean },
): string {
  const texts = assembled.ranking ?? [];
  const ids = assembled.rankingIds ?? [];
  const rows = texts.map((text, index) => (options.withIds ? [ids[index], text] : [text]));
  return digestOfText(JSON.stringify(rows));
}

describe('the identity sequence behind the ranking', () => {
  it('is aligned with the text ranking and keeps both copies of a repeated text', () => {
    // The same text twice, with distinct ids: the selection scores every turn it was handed, so both
    // copies rank ahead of the lower-scoring turn. A text-only array cannot say which copy is first.
    const turns = [turn('alpha', 0, 'a0'), turn('beta', 1, 'b1'), turn('alpha', 2, 'a2')];
    const assembled = buildPrompt(QUESTION, turns, 'extractive', {
      maxChars: budgetForRoom(turns, formatEvidence([turns[0]!]).length),
      relevanceFor: (_question, candidate) => (candidate === 'alpha' ? 1 : 0),
    });

    expect(assembled.ranking).toEqual(['alpha', 'alpha', 'beta']);
    expect(assembled.rankingIds).toEqual(['a0', 'a2', 'b1']);
  });

  it('gives the same corpus the same identity digest on two builds', () => {
    const turns = Array.from({ length: 5 }, (_, index) =>
      turn(`turn ${index}`.padEnd(24, '.'), index),
    );
    const scores = new Map([
      [turns[0]!.content, 0.2],
      [turns[1]!.content, 0.9],
      [turns[2]!.content, 0.4],
      [turns[3]!.content, 0.7],
      [turns[4]!.content, 0.1],
    ]);
    const build = () =>
      buildPrompt(QUESTION, turns, 'extractive', {
        maxChars: budgetForRoom(turns, formatEvidence([turns[1]!, turns[3]!, turns[2]!]).length),
        relevanceFor: (_question, candidate) => scores.get(candidate) ?? 0,
      });

    const first = build();
    const second = build();
    expect(identityDigest(first, { withIds: true })).toBe(
      identityDigest(second, { withIds: true }),
    );
    expect(first.rankingIds).toEqual(second.rankingIds);
  });

  it('needs the ids: two corpora with swapped duplicate ids collide once the ids are dropped', () => {
    // Same texts, same scores, same arrivals -- only the identities of the two 'alpha' turns are
    // exchanged. The text ranking is identical by construction; the identity sequence is not.
    const left = [
      turn('alpha', 0, 'left-0'),
      turn('beta', 1, 'left-1'),
      turn('alpha', 2, 'left-2'),
    ];
    const right = [
      turn('alpha', 0, 'right-0'),
      turn('beta', 1, 'right-1'),
      turn('alpha', 2, 'right-2'),
    ];
    const build = (turns: readonly AdmittedTurn[]) =>
      buildPrompt(QUESTION, turns, 'extractive', {
        maxChars: budgetForRoom(turns, formatEvidence([turns[0]!]).length),
        relevanceFor: (_question, candidate) => (candidate === 'alpha' ? 1 : 0),
      });

    const a = build(left);
    const b = build(right);
    // Collision without ids: the negative control the gate reads as "the ids were removed".
    expect(identityDigest(a, { withIds: false })).toBe(identityDigest(b, { withIds: false }));
    // Distinguishable with ids: the property the identity sequence exists to carry.
    expect(identityDigest(a, { withIds: true })).not.toBe(identityDigest(b, { withIds: true }));
  });

  it('is absent exactly where the ranking is absent, including the fits path', () => {
    const turns = [turn('alpha', 0), turn('beta', 1)];
    const fits = buildPrompt(QUESTION, turns, 'extractive');
    expect(fits.ranking).toBeUndefined();
    expect(fits.rankingIds).toBeUndefined();
  });

  it('is published by the turn-fill selector as well', () => {
    const turns = [turn('alpha', 0, 'f0'), turn('beta', 1, 'f1'), turn('alpha', 2, 'f2')];
    const assembled = buildPrompt(QUESTION, turns, 'extractive', {
      maxChars: budgetForRoom(turns, formatEvidence([turns[0]!]).length),
      relevanceFor: (_question, candidate) => (candidate === 'alpha' ? 1 : 0),
      relevanceUnits: 'turn-fill',
    });

    expect(assembled.ranking).toEqual(['alpha', 'alpha', 'beta']);
    expect(assembled.rankingIds).toEqual(['f0', 'f2', 'f1']);
  });
});
