/**
 * The shapes cache key and the caller-owned cache wrapper.
 *
 * The kernel must not hold the cache; the caller does. What these tests pin is the two halves of
 * that contract: the key is `fingerprintQuads` (reorder-stable, edit-sensitive), and the wrapper's
 * `hit` transition follows the caller's map rather than any hidden state — miss, hit, reordered
 * still a hit, edited a miss with a new entry.
 */

import { describe, expect, it } from 'vitest';

import { shapesCacheKey, readShapesGraphCached, type ShapesCache } from '../index.js';
import { parseNTriples } from '../ntriples.js';
import { fingerprintQuads } from '../terms.js';
import { readShapesGraph } from '../shapes.js';

const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const EX = 'https://example.test/';

const SHAPES_TEXT = [
  `_:shape <${RDF}type> <${SH}NodeShape> .`,
  `_:shape <${SH}targetNode> <${EX}alice> .`,
  `_:shape <${SH}property> _:property .`,
  `_:property <${SH}path> <${EX}name> .`,
  `_:property <${SH}minCount> "1"^^<http://www.w3.org/2001/XMLSchema#integer> .`,
].join('\n');

const SHAPES = parseNTriples(SHAPES_TEXT);

describe('the shapes cache', () => {
  it('derives the key from the canonical quad fingerprint', () => {
    expect(shapesCacheKey(SHAPES)).toBe(fingerprintQuads(SHAPES));
    expect(shapesCacheKey([...SHAPES].reverse())).toBe(shapesCacheKey(SHAPES));
  });

  it('misses, caches, then hits and reuses the compiled graph', () => {
    const cache: ShapesCache = new Map();
    const first = readShapesGraphCached(cache, SHAPES);
    expect(first.hit).toBe(false);
    expect(first.fingerprint).toBe(shapesCacheKey(SHAPES));
    expect(first.graph).toEqual(readShapesGraph(SHAPES));
    expect(cache.size).toBe(1);

    const second = readShapesGraphCached(cache, SHAPES);
    expect(second.hit).toBe(true);
    expect(second.graph).toBe(first.graph);
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(cache.size).toBe(1);
  });

  it('hits on reordered input and misses on an edited shape', () => {
    const cache: ShapesCache = new Map();
    const first = readShapesGraphCached(cache, SHAPES);
    const reordered = readShapesGraphCached(cache, [...SHAPES].reverse());
    expect(reordered.hit).toBe(true);
    expect(reordered.fingerprint).toBe(first.fingerprint);

    const edited = [
      ...SHAPES,
      parseNTriples(
        `_:property <${SH}minLength> "2"^^<http://www.w3.org/2001/XMLSchema#integer> .`,
      )[0]!,
    ];
    const changed = readShapesGraphCached(cache, edited);
    expect(changed.hit).toBe(false);
    expect(changed.fingerprint).not.toBe(first.fingerprint);
    expect(cache.size).toBe(2);
    expect(Object.isFrozen(first)).toBe(true);
  });
});
