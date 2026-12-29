/**
 * The shared server-side SVG primitives: deterministic number formatting, text fitting on code
 * point boundaries, IRI local names and the accessible document frame each drawing is wrapped in.
 */
import { describe, expect, it } from 'vitest';

import { fitText, localName, numberText, svgDocument } from '../index.js';

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

describe('numberText', () => {
  it('writes integers and one-decimal numbers as short literals', () => {
    expect(numberText(0)).toBe('0');
    expect(numberText(-0.04)).toBe('0');
    expect(numberText(2)).toBe('2');
    expect(numberText(320)).toBe('320');
    expect(numberText(-12)).toBe('-12');
    expect(numberText(2.25)).toBe('2.3');
    expect(numberText(134.48)).toBe('134.5');
  });

  it('refuses a non-finite coordinate instead of writing NaN', () => {
    expect(errorOf(() => numberText(Number.NaN))).toBe(
      'svg coordinates must be finite, received NaN',
    );
    expect(errorOf(() => numberText(Number.POSITIVE_INFINITY))).toBe(
      'svg coordinates must be finite, received Infinity',
    );
  });
});

describe('fitText', () => {
  it('returns text that fits and cuts longer text with an ellipsis', () => {
    expect(fitText('alpha', 100)).toBe('alpha');
    expect(fitText('abcdefghij', 64)).toBe('abcdefghij');
    expect(fitText('abcdefghij', 63.9)).toBe('abcdefgh…');
  });

  it('never splits a surrogate pair and keeps an ellipsis at the smallest width', () => {
    expect(fitText('😀😀😀', 12.8)).toBe('😀…');
    expect(Array.from(fitText('😀😀😀', 12.8))).toHaveLength(2);
    expect(fitText('ab', 0)).toBe('…');
  });
});

describe('localName', () => {
  it('takes the text after the last hash or slash and falls back to the whole IRI', () => {
    expect(localName('http://example.org/ns#foo')).toBe('foo');
    expect(localName('http://example.org/a/b')).toBe('b');
    expect(localName('urn:foo')).toBe('urn:foo');
    expect(localName('http://example.org/x#')).toBe('http://example.org/x#');
    expect(localName('http://example.org/x/')).toBe('http://example.org/x/');
  });
});

describe('svgDocument', () => {
  it('frames a drawing with an accessible title, description and view box', () => {
    const svg = svgDocument({
      id: 'skos-tree',
      title: 'A <b>',
      description: 'D & "e" and \'f\'',
      width: 640,
      height: 420.5,
      body: '<circle/>',
    });
    expect(svg).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" class="pg-svg" viewBox="0 0 640 420.5" ' +
        'width="640" height="420.5" role="img" aria-labelledby="skos-tree-title skos-tree-desc" ' +
        'focusable="false">\n' +
        '<title id="skos-tree-title">A &lt;b&gt;</title>\n' +
        '<desc id="skos-tree-desc">D &amp; &quot;e&quot; and &#39;f&#39;</desc>\n' +
        '<circle/></svg>',
    );
  });

  it('refuses an invalid id and non-positive dimensions', () => {
    const base = { id: 'ok', title: 't', description: 'd', width: 10, height: 10, body: '' };
    expect(errorOf(() => svgDocument({ ...base, id: 'Bad' }))).toBe(
      'svg document id "Bad" is not a lower-case identifier',
    );
    expect(errorOf(() => svgDocument({ ...base, id: '1abc' }))).toBe(
      'svg document id "1abc" is not a lower-case identifier',
    );
    expect(errorOf(() => svgDocument({ ...base, width: 0 }))).toBe(
      'svg document dimensions must be positive',
    );
    expect(errorOf(() => svgDocument({ ...base, height: 0 }))).toBe(
      'svg document dimensions must be positive',
    );
  });
});
