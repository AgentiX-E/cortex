/**
 * Tests for the opt-in fixed-slot recurrent archive and stream-consistency check.
 *
 * Every branch is asserted, including the error paths: a library whose only
 * defensive code is the happy path is a library whose invalid inputs are found
 * in production.
 */
import { describe, expect, it } from 'vitest';
import {
  RecurrentArchive,
  kullbackLeibler,
  softmaxDistribution,
  streamConsistency,
} from '../archive/index.js';

describe('RecurrentArchive', () => {
  it('defaults to 16 slots x 20 dims x 200 recent and reports shape', () => {
    const archive = new RecurrentArchive();
    expect(archive.slotCount).toBe(16);
    expect(archive.dimensions).toBe(20);
    expect(archive.recentCapacity).toBe(200);
    expect(archive.updateCount).toBe(0);
    expect(archive.stateBytes()).toBe(16 * 20 * 4 + 200 * 4 + 16);
    expect(archive.decoderTokens()).toBe(216);
    expect(archive.recentSuffix()).toEqual([]);
    expect(archive.slots()).toHaveLength(16);
    expect(archive.slots()[0]).toEqual(new Array(20).fill(0));
  });

  it('rejects every out-of-domain option', () => {
    expect(() => new RecurrentArchive({ slots: 0 })).toThrow(/slots/);
    expect(() => new RecurrentArchive({ slots: 1.5 })).toThrow(/slots/);
    expect(() => new RecurrentArchive({ dimensions: 0 })).toThrow(/dimensions/);
    expect(() => new RecurrentArchive({ recentCapacity: -1 })).toThrow(/recentCapacity/);
    expect(() => new RecurrentArchive({ recentCapacity: 1.2 })).toThrow(/recentCapacity/);
    expect(() => new RecurrentArchive({ normCap: Number.NaN })).toThrow(/normCap/);
    expect(() => new RecurrentArchive({ normCap: 0 })).toThrow(/normCap/);
    expect(() => new RecurrentArchive({ gateBias: Number.POSITIVE_INFINITY })).toThrow(/gateBias/);
    expect(() => new RecurrentArchive({ slotWeight: -1 })).toThrow(/slotWeight/);
    expect(() => new RecurrentArchive({ recentWeight: -0.1 })).toThrow(/recentWeight/);
  });

  it('accepts a custom gate projection and validates its shape and finiteness', () => {
    const gateWeights = [
      [1, 0],
      [0, 1],
    ];
    const archive = new RecurrentArchive({ slots: 2, dimensions: 2, gateWeights });
    expect(archive.update([0])).toBe(true);
    expect(() => new RecurrentArchive({ slots: 2, dimensions: 2, gateWeights: [[1, 0]] })).toThrow(
      /one row per slot/,
    );
    expect(
      () => new RecurrentArchive({ slots: 2, dimensions: 2, gateWeights: [[1], [0, 1]] }),
    ).toThrow(/one entry per dimension/);
    expect(
      () =>
        new RecurrentArchive({
          slots: 2,
          dimensions: 2,
          gateWeights: [
            [1, Number.NaN],
            [0, 1],
          ],
        }),
    ).toThrow(/finite/);
  });

  it('treats an empty segment as a padding-only no-op', () => {
    const archive = new RecurrentArchive({ slots: 2, dimensions: 3 });
    expect(archive.update([])).toBe(false);
    expect(archive.updateCount).toBe(0);
    expect(archive.slots()).toEqual([
      [0, 0, 0],
      [0, 0, 0],
    ]);
  });

  it('folds segments through the slot-wise gate and projects slot norms', () => {
    const archive = new RecurrentArchive({
      slots: 2,
      dimensions: 3,
      normCap: 0.1,
      gateBias: 0,
    });
    expect(archive.update([0, 0, 1, 2])).toBe(true);
    expect(archive.updateCount).toBe(1);
    const matrix = archive.slots();
    for (const row of matrix) {
      const norm = Math.sqrt(row.reduce((sum, value) => sum + value * value, 0));
      expect(norm).toBeLessThanOrEqual(0.1 + 1e-12);
      expect(norm).toBeGreaterThan(0);
    }
  });

  it('does not project when the slot norm is under the cap', () => {
    const archive = new RecurrentArchive({ slots: 1, dimensions: 2, normCap: 100 });
    archive.update([0]);
    const row = archive.slots()[0]!;
    expect(row[0]).toBeGreaterThan(0);
    expect(row[1]).toBe(0);
  });

  it('rejects out-of-alphabet unit ids on update, recent and logits', () => {
    const archive = new RecurrentArchive({ slots: 1, dimensions: 2 });
    expect(() => archive.update([2])).toThrow(/outside/);
    expect(() => archive.update([1.5])).toThrow(/outside/);
    expect(() => archive.pushRecent([-1])).toThrow(/outside/);
    expect(() => archive.logits(2)).toThrow(/outside/);
  });

  it('keeps the last recentCapacity units and treats zero capacity as empty', () => {
    const archive = new RecurrentArchive({ slots: 1, dimensions: 3, recentCapacity: 2 });
    archive.pushRecent([0, 1, 2]);
    expect(archive.recentSuffix()).toEqual([1, 2]);
    archive.pushRecent([0]);
    expect(archive.recentSuffix()).toEqual([0]);
    const copy = archive.recentSuffix() as number[];
    copy.push(2);
    expect(archive.recentSuffix()).toEqual([0]);

    const zero = new RecurrentArchive({ slots: 1, dimensions: 2, recentCapacity: 0 });
    zero.pushRecent([0, 1]);
    expect(zero.recentSuffix()).toEqual([]);
    expect(zero.decoderTokens()).toBe(1);
  });

  it('scores logits from weighted slots plus recent counts', () => {
    const archive = new RecurrentArchive({
      slots: 1,
      dimensions: 2,
      gateBias: 100,
      slotWeight: 2,
      recentWeight: 0.5,
    });
    archive.update([0]);
    archive.pushRecent([1, 1]);
    const logits = archive.logits(0);
    expect(logits).toHaveLength(2);
    // Slot row has moved toward [1, 0]; query 0 weights it by exp(2 * row[0]).
    expect(logits[0]!).toBeGreaterThan(logits[1]!);
    expect(logits[1]!).toBeCloseTo(1, 10);
  });

  it('returns a deep copy from slots()', () => {
    const archive = new RecurrentArchive({ slots: 1, dimensions: 2 });
    archive.update([0, 1]);
    const copy = archive.slots() as number[][];
    copy[0]![0] = 999;
    expect(archive.slots()[0]![0]).not.toBe(999);
  });

  it('clone is independent and reset clears state', () => {
    const archive = new RecurrentArchive({ slots: 1, dimensions: 2 });
    archive.update([0]);
    archive.pushRecent([1]);
    const copy = archive.clone();
    expect(copy.slots()).toEqual(archive.slots());
    expect(copy.recentSuffix()).toEqual([1]);
    expect(copy.updateCount).toBe(1);
    copy.update([1, 1, 1]);
    expect(archive.updateCount).toBe(1);
    expect(copy.slots()).not.toEqual(archive.slots());
    archive.reset();
    expect(archive.updateCount).toBe(0);
    expect(archive.recentSuffix()).toEqual([]);
    expect(archive.slots()).toEqual([[0, 0]]);
  });

  it('blendWith interpolates states and validates shape and gamma', () => {
    const a = new RecurrentArchive({ slots: 1, dimensions: 2 });
    const b = new RecurrentArchive({ slots: 1, dimensions: 2 });
    a.update([0]);
    b.update([1]);
    const original = a.slots()[0]!;
    const other = b.slots()[0]!;
    a.blendWith(b, 0.5);
    expect(a.slots()[0]![0]).toBeCloseTo(0.5 * original[0]! + 0.5 * other[0]!, 10);
    expect(a.slots()[0]![1]).toBeCloseTo(0.5 * original[1]! + 0.5 * other[1]!, 10);
    a.blendWith(b, 0);
    expect(a.slots()[0]![0]).toBeCloseTo(0.5 * original[0]! + 0.5 * other[0]!, 10);
    expect(() => a.blendWith(b, -0.1)).toThrow(/gamma/);
    expect(() => a.blendWith(b, 1.1)).toThrow(/gamma/);
    expect(() => a.blendWith(b, Number.NaN)).toThrow(/gamma/);
    const wrongShape = new RecurrentArchive({ slots: 2, dimensions: 2 });
    expect(() => a.blendWith(wrongShape, 0.5)).toThrow(/same shape/);
  });
});

describe('stream consistency primitives', () => {
  it('softmaxDistribution validates and normalises', () => {
    expect(() => softmaxDistribution([])).toThrow(/non-empty/);
    expect(() => softmaxDistribution([1], 0)).toThrow(/temperature/);
    expect(() => softmaxDistribution([1], Number.NaN)).toThrow(/temperature/);
    expect(() => softmaxDistribution([1, Number.NaN])).toThrow(/finite/);
    const distribution = softmaxDistribution([0, 0], 1);
    expect(distribution.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(distribution[0]).toBeCloseTo(0.5, 12);
  });

  it('kullbackLeibler validates and handles zero-probability support', () => {
    expect(() => kullbackLeibler([], [])).toThrow(/equal length/);
    expect(() => kullbackLeibler([1], [1, 2])).toThrow(/equal length/);
    expect(() => kullbackLeibler([-0.1, 1.1], [0.5, 0.5])).toThrow(/non-negative/);
    expect(() => kullbackLeibler([Number.NaN, 1], [0.5, 0.5])).toThrow(/finite/);
    expect(kullbackLeibler([1, 0], [0.5, 0.5])).toBeCloseTo(Math.log(2), 12);
    expect(kullbackLeibler([1, 0], [0, 1])).toBe(Number.POSITIVE_INFINITY);
    expect(kullbackLeibler([0.5, 0.5], [0.5, 0.5])).toBeCloseTo(0, 12);
  });

  it('streamConsistency compares sequential and packed updates and returns an aligned copy', () => {
    const prefix = new RecurrentArchive({ slots: 2, dimensions: 4 });
    prefix.update([0, 1, 2, 3]);
    const reading = streamConsistency(
      prefix,
      [
        [0, 1],
        [2, 3],
      ],
      0,
      { gamma: 0.25, temperature: 2 },
    );
    expect(reading.sequential).toHaveLength(4);
    expect(reading.packed).toHaveLength(4);
    expect(reading.kl).toBeGreaterThanOrEqual(0);
    expect(reading.aligned).toBeInstanceOf(RecurrentArchive);
    expect(reading.aligned).not.toBe(prefix);
    // The aligned state lies between the sequential and packed states.
    const seq = prefix.clone();
    seq.update([0, 1]);
    seq.update([2, 3]);
    const pack = prefix.clone();
    pack.update([0, 1, 2, 3]);
    const expected = seq.clone();
    expected.blendWith(pack, 0.25);
    expect(reading.aligned.slots()).toEqual(expected.slots());
    // Defaults apply when options are omitted.
    const defaulted = streamConsistency(prefix, [[0, 1]], 2);
    expect(defaulted.aligned).toBeInstanceOf(RecurrentArchive);
  });

  it('streamConsistency refuses empty segments and invalid gamma', () => {
    const prefix = new RecurrentArchive({ slots: 1, dimensions: 2 });
    expect(() => streamConsistency(prefix, [], 0)).toThrow(/at least one segment/);
    expect(() => streamConsistency(prefix, [[0]], 0, { gamma: 2 })).toThrow(/gamma/);
    expect(() => streamConsistency(prefix, [[0]], 0, { gamma: Number.NaN })).toThrow(/gamma/);
  });
});
