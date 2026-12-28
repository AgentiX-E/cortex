/**
 * SHACL shape readings: the label projection over decoder chunks, its argument checks, and the
 * end-to-end reading of a SHACL upload.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { readShapes, shapesOf } from '../index.js';

function chunk(labels?: Record<string, string>): NormalisedChunk {
  return {
    id: 'c',
    kind: 'symbol',
    span: { start: 0, end: 1 },
    text: 'x',
    ...(labels === undefined ? {} : { labels }),
  };
}

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

const SHACL = [
  '@prefix sh: <http://www.w3.org/ns/shacl#> .',
  '@prefix ex: <http://example.org/> .',
  'ex:PersonShape a sh:NodeShape ; sh:targetClass ex:Person ; sh:property ex:NameShape .',
  'ex:NameShape a sh:PropertyShape ; sh:path ex:name ; sh:minCount 1 ; sh:maxCount 1 .',
  '',
].join('\n');

const TURTLE = [
  '@prefix ex: <http://example.org/> .',
  'ex:subject ex:predicate ex:object .',
  '',
].join('\n');

describe('shapesOf', () => {
  it('projects shapes sorted by id with parameters sorted by name', () => {
    const projection = shapesOf([
      chunk({
        shaclElement: 'shape',
        shapeId: 'http://example.org/PropertyShape',
        shapeKind: 'property',
        path: 'http://example.org/name',
        minCount: '1',
        maxCount: '2',
        deactivated: 'false',
      }),
      chunk({
        shaclElement: 'shape',
        shapeId: 'http://example.org/NodeShape',
        shapeKind: 'node',
        targetClass: 'http://example.org/Person, http://example.org/Agent',
        deactivated: 'true',
        description: '',
      }),
      chunk({
        shaclElement: 'shape',
        shapeId: 'http://example.org/BothShape',
        shapeKind: 'both',
      }),
    ]);
    expect(projection.otherChunks).toBe(0);
    expect(projection.shapes).toEqual([
      {
        id: 'http://example.org/BothShape',
        kind: 'both',
        parameters: [],
      },
      {
        id: 'http://example.org/NodeShape',
        kind: 'node',
        parameters: [
          { name: 'deactivated', values: ['true'] },
          { name: 'description', values: [] },
          {
            name: 'targetClass',
            values: ['http://example.org/Person', 'http://example.org/Agent'],
          },
        ],
      },
      {
        id: 'http://example.org/PropertyShape',
        kind: 'property',
        parameters: [
          { name: 'deactivated', values: ['false'] },
          { name: 'maxCount', values: ['2'] },
          { name: 'minCount', values: ['1'] },
          { name: 'path', values: ['http://example.org/name'] },
        ],
      },
    ]);
  });

  it('counts unlabelled chunks as other chunks', () => {
    const projection = shapesOf([chunk(), chunk({ skosElement: 'concept' })]);
    expect(projection).toEqual({ shapes: [], otherChunks: 2 });
  });

  it('rejects malformed shape chunks by name', () => {
    expect(errorOf(() => shapesOf([chunk({ shaclElement: 'node', shapeId: 's' })]))).toBe(
      'shapesOf received unknown shaclElement "node"',
    );
    expect(errorOf(() => shapesOf([chunk({ shaclElement: 'shape' })]))).toBe(
      'shapesOf needs every shape to carry a non-blank shapeId',
    );
    expect(errorOf(() => shapesOf([chunk({ shaclElement: 'shape', shapeId: '  ' })]))).toBe(
      'shapesOf needs every shape to carry a non-blank shapeId',
    );
    expect(
      errorOf(() =>
        shapesOf([
          chunk({ shaclElement: 'shape', shapeId: 's', shapeKind: 'node' }),
          chunk({ shaclElement: 'shape', shapeId: 's', shapeKind: 'node' }),
        ]),
      ),
    ).toBe('shapesOf received duplicate shape id "s"');
    expect(errorOf(() => shapesOf([chunk({ shaclElement: 'shape', shapeId: 's' })]))).toBe(
      'shapesOf needs every shape kind to be node, property or both',
    );
    expect(
      errorOf(() => shapesOf([chunk({ shaclElement: 'shape', shapeId: 's', shapeKind: 'mixed' })])),
    ).toBe('shapesOf needs every shape kind to be node, property or both');
  });
});

describe('readShapes', () => {
  it('reads a SHACL upload end to end', async () => {
    const reading = await readShapes('shapes.ttl', new TextEncoder().encode(SHACL));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('shacl');
    expect(reading.fileName).toBe('shapes.ttl');
    expect(reading.otherChunks).toBe(0);
    expect(reading.refusals).toEqual([]);
    expect(reading.shapes.map((shape) => [shape.id, shape.kind])).toEqual([
      ['http://example.org/NameShape', 'property'],
      ['http://example.org/PersonShape', 'node'],
    ]);
    const name = reading.shapes[0];
    expect(name?.parameters.find((parameter) => parameter.name === 'path')?.values).toEqual([
      'http://example.org/name',
    ]);
    expect(name?.parameters.find((parameter) => parameter.name === 'minCount')?.values).toEqual([
      '1',
    ]);
    const person = reading.shapes[1];
    expect(
      person?.parameters.find((parameter) => parameter.name === 'targetClass')?.values,
    ).toEqual(['http://example.org/Person']);
  });

  it('accepts a non-SHACL upload with empty shapes and counts its chunks', async () => {
    const reading = await readShapes('plain.ttl', new TextEncoder().encode(TURTLE));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('turtle');
    expect(reading.shapes).toEqual([]);
    expect(reading.otherChunks).toBeGreaterThan(0);
  });

  it('returns the ingest refusals for an empty upload', async () => {
    const reading = await readShapes('empty.ttl', new Uint8Array());
    expect(reading.ok).toBe(false);
    expect(reading.fileName).toBe('empty.ttl');
    expect(reading.refusals.length).toBeGreaterThan(0);
  });

  it('rejects a blank name and a non-byte body', async () => {
    await expect(readShapes('  ', new Uint8Array())).rejects.toThrow(
      'readShapes needs a non-blank file name',
    );
    await expect(readShapes('a.ttl', 'text' as unknown as Uint8Array)).rejects.toThrow(
      'readShapes needs the file bytes as a Uint8Array',
    );
  });
});
