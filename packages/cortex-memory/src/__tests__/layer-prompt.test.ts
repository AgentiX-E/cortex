/**
 * Durable tests for the stable-prefix partition.
 *
 * The legacy builder is not touched by this increment, so the central gate is expressible directly:
 * `buildPrompt` at a declared room returns the same bytes whether or not the partition entry point
 * exists, and `partitionedBuildPrompt` is that same body prefixed by the stable block inside the
 * same declared room.
 */
import { describe, expect, it } from 'vitest';
import { createMemory } from '@agentix-e/cortex-core';
import {
  PARTITION_SEPARATOR,
  digestOfText,
  partitionPrompt,
  partitionedBuildPrompt,
  routeInstructions,
  type AdmittedTurn,
} from '../index.js';
import { buildPrompt } from '../prompt.js';

const TURNS: AdmittedTurn[] = [
  { ...createMemory({ content: 'I moved to Lisbon in May 2023.' }), ordinal: 0 },
  { ...createMemory({ content: 'The lease runs for two years.' }), ordinal: 1 },
];
const QUESTION = 'When did the speaker move to Lisbon?';
const STABLE = 'You are a careful assistant.\nScene: moving house.';

describe('partitionPrompt', () => {
  it('joins the two blocks and reports both digests', () => {
    const result = partitionPrompt(STABLE, 'dynamic body');
    expect(result.prompt).toBe(`${STABLE}${PARTITION_SEPARATOR}dynamic body`);
    expect(result.stableDigest).toBe(digestOfText(STABLE));
    expect(result.promptDigest).toBe(digestOfText(result.prompt));
    expect(Object.isFrozen(result)).toBe(true);
    expect(partitionPrompt(STABLE, 'dynamic body')).toEqual(result);
  });

  it('changes the stable digest only when the stable block changes', () => {
    const a = partitionPrompt(STABLE, 'one body');
    const b = partitionPrompt(STABLE, 'another body');
    expect(a.stableDigest).toBe(b.stableDigest);
    expect(a.promptDigest).not.toBe(b.promptDigest);
  });

  it('refuses a blank block on either side', () => {
    expect(() => partitionPrompt('   ', 'body')).toThrow(/stable must not be blank/);
    expect(() => partitionPrompt(STABLE, '\n ')).toThrow(/dynamic must not be blank/);
    expect(() => partitionPrompt(42 as never, 'body')).toThrow(/stable must not be blank/);
  });
});

describe('partitionedBuildPrompt', () => {
  it('prints the stable block first and leaves the legacy builder byte-identical', () => {
    const legacy = buildPrompt(QUESTION, TURNS, 'extractive', { maxChars: 6000 });
    const partitioned = partitionedBuildPrompt(
      QUESTION,
      TURNS,
      'extractive',
      { maxChars: 6000 },
      STABLE,
    );
    expect(partitioned.prompt.startsWith(`${STABLE}${PARTITION_SEPARATOR}`)).toBe(true);
    expect(partitioned.prompt).toBe(
      `${STABLE}${PARTITION_SEPARATOR}${buildPrompt(QUESTION, TURNS, 'extractive', { maxChars: 6000 - STABLE.length - PARTITION_SEPARATOR.length }).prompt}`,
    );
    expect(partitioned.stableDigest).toBe(digestOfText(STABLE));
    expect(partitioned.promptDigest).toBe(digestOfText(partitioned.prompt));
    // The legacy call after the partition is the same bytes as before it.
    expect(buildPrompt(QUESTION, TURNS, 'extractive', { maxChars: 6000 }).prompt).toBe(
      legacy.prompt,
    );
    expect(partitioned.evidenceChars).toBeGreaterThan(0);
  });

  it('keeps the whole prompt inside the declared room', () => {
    for (const maxChars of [4000, 6000, 12_000]) {
      const assembled = partitionedBuildPrompt(QUESTION, TURNS, 'extractive', { maxChars }, STABLE);
      expect(assembled.prompt.length).toBeLessThanOrEqual(maxChars);
    }
  });

  it('falls back to the builder default room when none is declared', () => {
    const assembled = partitionedBuildPrompt(QUESTION, TURNS, 'extractive', {}, STABLE);
    expect(assembled.prompt.startsWith(STABLE)).toBe(true);
    expect(assembled.prompt).toContain(QUESTION);
  });

  it('refuses a room that cannot hold the prefix, a blank prefix and a bad room', () => {
    const overhead = STABLE.length + PARTITION_SEPARATOR.length;
    expect(() =>
      partitionedBuildPrompt(QUESTION, TURNS, 'extractive', { maxChars: overhead }, STABLE),
    ).toThrow(/no room for the dynamic block/);
    expect(() =>
      partitionedBuildPrompt(QUESTION, TURNS, 'extractive', { maxChars: 1000 }, '  '),
    ).toThrow(/stable must not be blank/);
    expect(() =>
      partitionedBuildPrompt(QUESTION, TURNS, 'extractive', { maxChars: 0 }, STABLE),
    ).toThrow(/positive integer/);
    expect(() =>
      partitionedBuildPrompt(QUESTION, TURNS, 'extractive', { maxChars: 1.5 }, STABLE),
    ).toThrow(/positive integer/);
  });
});

describe('partitionedBuildPrompt with relocated instructions', () => {
  const instruction = routeInstructions('extractive');
  const stableWithInstructions = `${STABLE}\n\n${instruction}`;

  it('prints the stable block then the exact route instruction, and leaves the legacy builder alone', () => {
    const legacy = buildPrompt(QUESTION, TURNS, 'extractive', { maxChars: 6000 }).prompt;
    expect(legacy.endsWith(`\n\n${instruction}`)).toBe(true);
    const relocated = partitionedBuildPrompt(
      QUESTION,
      TURNS,
      'extractive',
      { maxChars: 6000 },
      STABLE,
      true,
    );
    expect(relocated.prompt.startsWith(`${stableWithInstructions}${PARTITION_SEPARATOR}`)).toBe(
      true,
    );
    expect(relocated.stableDigest).toBe(digestOfText(stableWithInstructions));
    expect(relocated.promptDigest).toBe(digestOfText(relocated.prompt));
    expect(relocated.prompt.split(instruction)).toHaveLength(2);
    expect(relocated.prompt.length).toBeLessThanOrEqual(6000);
    // The dynamic tail is the legacy body without its instruction block.
    const body = relocated.prompt.slice(stableWithInstructions.length + PARTITION_SEPARATOR.length);
    expect(body.startsWith('EVIDENCE:')).toBe(true);
    expect(body.includes(instruction)).toBe(false);
    expect(body).toContain(QUESTION);
    expect(buildPrompt(QUESTION, TURNS, 'extractive', { maxChars: 6000 }).prompt).toBe(legacy);
  });

  it('keeps the instruction reserved inside the declared room for a tight budget', () => {
    for (const maxChars of [4000, 6000, 12_000]) {
      const assembled = partitionedBuildPrompt(
        QUESTION,
        TURNS,
        'extractive',
        { maxChars },
        STABLE,
        true,
      );
      expect(assembled.prompt.length).toBeLessThanOrEqual(maxChars);
      expect(assembled.prompt).toContain(instruction);
    }
  });

  it('refuses a room too small for prefix, instruction and separator', () => {
    const overhead = stableWithInstructions.length + PARTITION_SEPARATOR.length;
    expect(() =>
      partitionedBuildPrompt(QUESTION, TURNS, 'extractive', { maxChars: overhead }, STABLE, true),
    ).toThrow(/no room for the dynamic block/);
  });
});

describe('routeInstructions and the instruction-omitted budget paths', () => {
  it('threads the question date only for the temporal contract', () => {
    const dated = routeInstructions('temporal', { questionDate: '2024-01-01' });
    expect(dated).toContain('2024-01-01');
    expect(routeInstructions('extractive')).not.toContain('2024-01-01');
    expect(routeInstructions('temporal')).toBe(routeInstructions('temporal', {}));
  });

  it('honours a room that cannot hold the instruction, the question separator or a turn', () => {
    const instruction = routeInstructions('extractive');
    const longTurn: AdmittedTurn = {
      ...createMemory({ content: `I moved to Lisbon in May 2023. ${'word '.repeat(400)}` }),
      ordinal: 0,
    };
    const questionLine = `QUESTION: ${QUESTION}`;

    // One character after the reserved instruction: no separator fits, and the omitted instruction
    // is not printed, so the dynamic body is empty.
    const noSeparator = buildPrompt(QUESTION, TURNS, 'extractive', {
      maxChars: instruction.length + 1,
      omitRouteInstructions: true,
    });
    expect(noSeparator.prompt).toBe('');
    expect(noSeparator.evidenceChars).toBe(0);

    // A question clipped inside the room leaves less than a separator after it.
    const clippedQuestion = buildPrompt(QUESTION, TURNS, 'extractive', {
      maxChars: instruction.length + 39,
      omitRouteInstructions: true,
    });
    expect(clippedQuestion.prompt.length).toBe(39);
    expect(clippedQuestion.prompt.startsWith('QUESTION: ')).toBe(true);
    expect(clippedQuestion.evidenceChars).toBe(0);

    // Exactly the instruction, the whole question and its separator: no room for a turn, so only the
    // question is printed (the instruction lives in the caller's stable prefix).
    const noTurn = buildPrompt(QUESTION, TURNS, 'extractive', {
      maxChars: instruction.length + questionLine.length + 2,
      omitRouteInstructions: true,
    });
    expect(noTurn.prompt).toBe(questionLine);
    expect(noTurn.evidenceChars).toBe(0);

    // Enough room for part of one turn: the evidence path assembles sections without the instruction.
    const clippedTurn = buildPrompt(QUESTION, [longTurn], 'extractive', {
      maxChars: 300,
      omitRouteInstructions: true,
    });
    expect(clippedTurn.evidenceChars).toBeGreaterThan(0);
    expect(clippedTurn.prompt.startsWith('EVIDENCE:\n')).toBe(true);
    expect(clippedTurn.prompt).toContain(QUESTION);
    expect(clippedTurn.prompt.includes(instruction)).toBe(false);
  });
});
