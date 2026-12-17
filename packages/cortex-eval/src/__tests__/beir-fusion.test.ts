/**
 * The pre-registered fusion designs: validation happens before any embedding call, and every design
 * fuses through the product's `reciprocalRankFusion` with its weight vector.
 */
import { describe, expect, it } from 'vitest';

import {
  BEIR_FUSION_DESIGNS,
  fuseBeirDesign,
  fusionDesignProblem,
  type BeirFusionDesign,
} from '../beir-fusion.js';

function design(name: string, weights: readonly [number, number]): BeirFusionDesign {
  return { name, weights };
}

describe('BEIR fusion design validation', () => {
  it('accepts the pre-registered designs and a custom valid list', () => {
    expect(BEIR_FUSION_DESIGNS).toHaveLength(6);
    expect(BEIR_FUSION_DESIGNS.map((entry) => entry.name)).toEqual([
      'rrf-1:1',
      'rrf-1:1.5',
      'rrf-1:2',
      'rrf-1:3',
      'rrf-1:0',
      'rrf-0:1',
    ]);
    expect(fusionDesignProblem(BEIR_FUSION_DESIGNS)).toBeNull();
    expect(fusionDesignProblem([design('custom', [0.5, 2])])).toBeNull();
  });

  it('refuses an empty design list or an unnamed design', () => {
    expect(fusionDesignProblem([])).toMatch(/at least one design/);
    expect(fusionDesignProblem([design('  ', [1, 1])])).toMatch(/non-empty name/);
  });

  it('refuses duplicate design names', () => {
    expect(fusionDesignProblem([design('x', [1, 1]), design('x', [1, 2])])).toMatch(/duplicate/);
  });

  it('refuses a weights tuple that is not two finite non-negative numbers', () => {
    const wrongLength = design('x', [1] as unknown as readonly [number, number]);
    expect(fusionDesignProblem([wrongLength])).toMatch(/exactly two weights/);
    for (const weights of [
      [-1, 1],
      [1, -1],
      [Number.NaN, 1],
      [1, Number.POSITIVE_INFINITY],
      [0, 0],
    ] as readonly (readonly [number, number])[]) {
      expect(fusionDesignProblem([design('x', weights)])).toMatch(
        /finite, non-negative and not both zero/,
      );
    }
  });
});

describe('fuseBeirDesign', () => {
  it('fuses the two lists under the design weights and truncates at depth', () => {
    const lexical = ['a', 'b'];
    const dense = ['b', 'c'];
    const equal = fuseBeirDesign(lexical, dense, [1, 1], 10, 60);
    expect(equal).toEqual(['b', 'a', 'c']);
    expect(fuseBeirDesign(lexical, dense, [1, 1], 1, 60)).toEqual(['b']);
    expect(fuseBeirDesign(lexical, dense, [1, 0], 10, 60)).toEqual(['a', 'b']);
    expect(fuseBeirDesign(lexical, dense, [0, 1], 10, 60)).toEqual(['b', 'c']);
  });
});
