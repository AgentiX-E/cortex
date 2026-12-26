/**
 * Code-point arithmetic: the unit every span in this package is expressed in.
 */
import { describe, expect, it } from 'vitest';
import { codePointLength, sliceCodePoints, splitLines, utf8Text } from '../text/codepoints.js';

describe('codePointLength', () => {
  it('counts code points rather than UTF-16 units', () => {
    expect(codePointLength('abc')).toBe(3);
    expect(codePointLength('𝒜')).toBe(1);
    expect(codePointLength('a𝒜b')).toBe(3);
    expect(codePointLength('')).toBe(0);
  });
});

describe('sliceCodePoints', () => {
  it('returns the half-open range of code points', () => {
    expect(sliceCodePoints('a𝒜bc', 0, 2)).toBe('a𝒜');
    expect(sliceCodePoints('a𝒜bc', 1, 3)).toBe('𝒜b');
    expect(sliceCodePoints('abc', 3, 5)).toBe('');
    expect(sliceCodePoints('abc', 2, 1)).toBe('');
  });
});

describe('splitLines', () => {
  it('carries the exact range each line occupies', () => {
    const lines = splitLines('ab\ncd\n');
    expect(lines).toEqual([
      { index: 0, text: 'ab', startCp: 0, endCp: 2 },
      { index: 1, text: 'cd', startCp: 3, endCp: 5 },
    ]);
  });

  it('drops the carriage return of a CRLF pair from the text and the span', () => {
    const lines = splitLines('ab\r\ncd\r\n');
    expect(lines).toEqual([
      { index: 0, text: 'ab', startCp: 0, endCp: 2 },
      { index: 1, text: 'cd', startCp: 4, endCp: 6 },
    ]);
  });

  it('keeps an interior blank line and emits no line for a trailing newline', () => {
    expect(splitLines('a\n\nb')).toEqual([
      { index: 0, text: 'a', startCp: 0, endCp: 1 },
      { index: 1, text: '', startCp: 2, endCp: 2 },
      { index: 2, text: 'b', startCp: 3, endCp: 4 },
    ]);
    expect(splitLines('a\n')).toHaveLength(1);
    expect(splitLines('')).toEqual([]);
  });

  it('counts spans in code points on a line holding astral characters', () => {
    const lines = splitLines('𝒜b\nc');
    expect(lines[0]).toEqual({ index: 0, text: '𝒜b', startCp: 0, endCp: 2 });
    expect(lines[1]).toEqual({ index: 1, text: 'c', startCp: 3, endCp: 4 });
  });
});

describe('utf8Text', () => {
  it('decodes UTF-8 bytes', () => {
    expect(utf8Text(new TextEncoder().encode('héllo'))).toBe('héllo');
  });
});
