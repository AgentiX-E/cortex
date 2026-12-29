/**
 * SHACL shape readings: each shape's id, kind and constraint parameters projected from the
 * decoder's chunk labels.
 *
 * ## What the reading keeps
 *
 * `cortex-io`'s SHACL adapter writes one labelled chunk per shape: `shapeId`, `shapeKind`
 * (`node`, `property` or `both`) and one label per constraint parameter holding the parameter's
 * values joined with `", "` (a list-valued parameter arrives as a parenthesised list). This module
 * projects those labels into shapes sorted by id with parameters sorted by name. A parameter value
 * that is itself a literal (`message`, `description`, `pattern`) may contain a comma, so the split
 * is the adapter's join boundary and the page prints the resulting values verbatim; no SHACL
 * evaluation happens here, the reading is an inspection view of what the shapes graph declares.
 *
 * ## Validation
 *
 * A chunk without a `shaclElement` label is counted in `otherChunks`. A chunk that claims
 * `shaclElement=shape` with a missing or duplicate id, an unknown element value or an unknown kind
 * throws a named error rather than being dropped silently.
 */

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { codePointCompare } from '@agentix-e/cortex-core/ontology';
import { readStructured } from './structured.js';
import type { UploadRefusal } from './upload.js';

/** One constraint parameter of a shape: its local name and its projected values. */
export type ShapeParameter = {
  readonly name: string;
  readonly values: readonly string[];
};

/** One SHACL shape as the reading carries it. */
export type ShaclShapeView = {
  readonly id: string;
  readonly kind: 'node' | 'property' | 'both';
  readonly parameters: readonly ShapeParameter[];
};

/** The shapes projected out of one chunk list. */
export type ShapesProjection = {
  readonly shapes: readonly ShaclShapeView[];
  /** Chunks that carried no `shaclElement` label. */
  readonly otherChunks: number;
};

/** An upload projected as a SHACL shapes graph, or the ingest refusals that stopped it. */
export type ShapesReading =
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly shapes: readonly ShaclShapeView[];
      readonly otherChunks: number;
      readonly refusals: readonly UploadRefusal[];
    }
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

const STRUCTURAL_KEYS: ReadonlySet<string> = new Set(['shaclElement', 'shapeId', 'shapeKind']);

function valuesOf(value: string): readonly string[] {
  return value === '' ? [] : value.split(', ');
}

/**
 * Project one chunk list into shapes sorted by id.
 *
 * Parameters are sorted by name and keep the adapter's value order; `otherChunks` counts chunks
 * with no `shaclElement` label. Throws on a malformed shape chunk or a duplicate shape id.
 */
export function shapesOf(chunks: readonly NormalisedChunk[]): ShapesProjection {
  const shapes: ShaclShapeView[] = [];
  const seen = new Set<string>();
  let otherChunks = 0;
  for (const chunk of chunks) {
    const labels = chunk.labels ?? {};
    const element = labels['shaclElement'];
    if (element === undefined) {
      otherChunks += 1;
      continue;
    }
    if (element !== 'shape') throw new Error(`shapesOf received unknown shaclElement "${element}"`);
    const id = labels['shapeId'];
    if (id === undefined || id.trim() === '') {
      throw new Error('shapesOf needs every shape to carry a non-blank shapeId');
    }
    if (seen.has(id)) throw new Error(`shapesOf received duplicate shape id "${id}"`);
    seen.add(id);
    const kind = labels['shapeKind'];
    if (kind !== 'node' && kind !== 'property' && kind !== 'both') {
      throw new Error('shapesOf needs every shape kind to be node, property or both');
    }
    const parameters: ShapeParameter[] = Object.keys(labels)
      .filter((name) => !STRUCTURAL_KEYS.has(name))
      .sort(codePointCompare)
      .map((name) => Object.freeze({ name, values: valuesOf(labels[name] as string) }));
    shapes.push(Object.freeze({ id, kind, parameters: Object.freeze(parameters) }));
  }
  return Object.freeze({
    shapes: Object.freeze(shapes.sort((left, right) => codePointCompare(left.id, right.id))),
    otherChunks,
  });
}

/**
 * Read one uploaded file and project its SHACL shapes. A file that decodes to no shape is still an
 * accepted reading with an empty list and `otherChunks` naming what was there.
 */
export async function readShapes(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<ShapesReading> {
  const read = await readStructured('readShapes', fileName, bytes, 'shapes', tenant);
  if (!read.ok) return Object.freeze({ ok: false, fileName, refusals: read.refusals });
  const projection = shapesOf(read.chunks);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: read.formatId,
    shapes: projection.shapes,
    otherChunks: projection.otherChunks,
    refusals: read.refusals,
  });
}
