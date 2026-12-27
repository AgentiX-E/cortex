/**
 * Anchors: the source digest and the check that a chunk still matches its own span.
 */
import { describe, expect, it } from 'vitest';
import { anchorFor, checkSpanText, sourceHash } from '../anchors/anchor.js';
import type { NormalisedChunk } from '../spi/contracts.js';

describe('sourceHash', () => {
  it('is a SHA-256 hex digest over the bytes', () => {
    const empty = sourceHash(new Uint8Array());
    expect(empty).toMatch(/^[0-9a-f]{64}$/);
    expect(empty).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sourceHash(new TextEncoder().encode('abc'))).not.toBe(empty);
  });

  it('agrees for equal bytes and differs for one flipped byte', () => {
    const text = new TextEncoder().encode('customer,amount\n1,2\n');
    const copy = new TextEncoder().encode('customer,amount\n1,2\n');
    expect(sourceHash(text)).toBe(sourceHash(copy));
    const flipped = Uint8Array.from(text);
    flipped[0] = 0x43;
    expect(sourceHash(flipped)).not.toBe(sourceHash(text));
  });
});

describe('anchorFor', () => {
  it('carries the file when one is given and omits it otherwise', () => {
    const withFile = anchorFor('h', 'graph://g', { start: 0, end: 4 }, 'lake/a.csv');
    expect(withFile).toEqual({
      sourceHash: 'h',
      graph: 'graph://g',
      file: 'lake/a.csv',
      span: '0:4',
    });
    const bare = anchorFor('h', 'graph://g', { start: 1, end: 2 });
    expect(bare).toEqual({ sourceHash: 'h', graph: 'graph://g', span: '1:2' });
    expect('file' in bare).toBe(false);
  });
});

describe('checkSpanText', () => {
  const chunk = (span: { start: number; end: number }, text: string): NormalisedChunk => ({
    id: 'c',
    kind: 'block',
    span,
    text,
  });

  it('accepts a span whose length equals the code-point length of the text', () => {
    expect(checkSpanText(chunk({ start: 2, end: 4 }, '𝒜b'))).toBeUndefined();
    expect(checkSpanText(chunk({ start: 5, end: 5 }, ''))).toBeUndefined();
  });

  it('refuses a span that is not a half-open non-negative range', () => {
    const negative = checkSpanText(chunk({ start: -1, end: 2 }, 'ab'));
    expect(negative?.reason).toBe('span-text-mismatch');
    expect(negative?.detail).toContain('half-open');
    const reversed = checkSpanText(chunk({ start: 3, end: 2 }, ''));
    expect(reversed?.reason).toBe('span-text-mismatch');
    const fractional = checkSpanText(chunk({ start: 0.5, end: 2 }, 'ab'));
    expect(fractional?.reason).toBe('span-text-mismatch');
  });

  it('refuses a span whose length disagrees with the text', () => {
    const refused = checkSpanText(chunk({ start: 0, end: 3 }, '𝒜b'));
    expect(refused?.reason).toBe('span-text-mismatch');
    expect(refused?.detail).toContain('covers 3 code points, text has 2');
  });
});
