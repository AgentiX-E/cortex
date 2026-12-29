/**
 * BioPAX pathway readings: the entities, class lists and property values projected from the
 * `biopax` decoder's chunk labels.
 *
 * ## What the reading keeps
 *
 * `cortex-io`'s BioPAX adapter writes one `symbol` chunk per typed BioPAX entity (`biopaxElement`
 * is `entity`, `biopaxClass` the comma-joined class names, `biopaxIri` the resource IRI,
 * `biopaxLevel` the source sharing level and one label per property keyed by the canonical
 * property name). `biopaxOf` parses those labels into a typed, deterministic view and validates
 * every shape: the element tag is known, a class list has no blank entry, the level is `2` or `3`,
 * every resource IRI appears once and property values are strings. A chunk without a
 * `biopaxElement` label belongs to another format sharing the upload and is counted in
 * `otherChunks`. A malformed label or an unknown element, level or duplicate IRI throws a named
 * `biopaxOf` error rather than being dropped silently.
 *
 * ## Why property values stay whole
 *
 * The adapter encodes one property as a single sorted, comma-joined label value. A literal may
 * itself contain a comma, so the reading keeps the label value verbatim as one string instead of
 * splitting it back into a list it cannot recover losslessly.
 *
 * ## Refusals
 *
 * A document the reader refuses arrives as `decode-failed` refusals with no chunk. `readBiopax`
 * keeps both outcomes: an accepted reading carries its entities plus any remaining refusals, a
 * refused one carries the decoder's refusals alone.
 */

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { readStructured } from './structured.js';
import type { UploadRefusal } from './upload.js';

/** The BioPAX release level an entity was declared in. */
export type BiopaxLevelView = 2 | 3;

/** One property label of an entity: the canonical term and its whole label value. */
export type BiopaxPropertyView = {
  readonly term: string;
  readonly value: string;
};

/** One typed BioPAX entity with its classes and properties. */
export type BiopaxEntityView = {
  readonly ordinal: number;
  readonly iri: string;
  readonly level: BiopaxLevelView;
  readonly classes: readonly string[];
  readonly properties: readonly BiopaxPropertyView[];
};

/** The projection of one decoded upload: the entities in file order and foreign chunks. */
export type BiopaxProjection = {
  readonly entities: readonly BiopaxEntityView[];
  readonly otherChunks: number;
};

/** One BioPAX upload: the decoder's entity view, or the refusals that stopped it. */
export type BiopaxReading =
  | ({
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly refusals: readonly UploadRefusal[];
    } & BiopaxProjection)
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

const RESERVED: ReadonlySet<string> = new Set([
  'biopaxElement',
  'biopaxClass',
  'biopaxIri',
  'biopaxLevel',
]);

function fail(message: string): never {
  throw new Error(message);
}

function textOf(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`biopaxOf received a malformed ${field}`);
  }
  return value;
}

function classesOf(value: unknown): readonly string[] {
  const text = textOf(value, 'biopaxClass');
  const classes = text.split(', ');
  if (classes.some((name) => name.trim() === '')) {
    fail('biopaxOf received a malformed biopaxClass');
  }
  return Object.freeze(classes);
}

function levelOf(value: unknown): BiopaxLevelView {
  if (value === '2') return 2;
  if (value === '3') return 3;
  return fail('biopaxOf received an entity with an unknown biopaxLevel');
}

function propertiesOf(labels: Readonly<Record<string, unknown>>): readonly BiopaxPropertyView[] {
  const terms = Object.keys(labels)
    .filter((term) => !RESERVED.has(term))
    .sort();
  return Object.freeze(
    terms.map((term) => {
      if (term.trim() === '') fail('biopaxOf received a blank property name');
      const value = labels[term];
      if (typeof value !== 'string') fail('biopaxOf received a malformed property value');
      return Object.freeze({ term, value });
    }),
  );
}

/**
 * Project one chunk list into a BioPAX reading.
 *
 * Entities keep chunk order and take one-based ordinals; `otherChunks` counts chunks without a
 * `biopaxElement` label. Throws on a malformed or unknown label, an unknown level, a blank class
 * or property name, a duplicate entity IRI or a non-string property value.
 */
export function biopaxOf(chunks: readonly NormalisedChunk[]): BiopaxProjection {
  const entities: BiopaxEntityView[] = [];
  const seen = new Set<string>();
  let otherChunks = 0;
  for (const chunk of chunks) {
    const labels: Readonly<Record<string, unknown>> = chunk.labels ?? {};
    const element = labels['biopaxElement'];
    if (element === undefined) {
      otherChunks += 1;
      continue;
    }
    if (element !== 'entity') {
      fail(`biopaxOf received unknown biopaxElement "${String(element)}"`);
    }
    const iri = textOf(labels['biopaxIri'], 'biopaxIri');
    if (seen.has(iri)) fail(`biopaxOf received duplicate entity IRI "${iri}"`);
    seen.add(iri);
    entities.push(
      Object.freeze({
        ordinal: entities.length + 1,
        iri,
        level: levelOf(labels['biopaxLevel']),
        classes: classesOf(labels['biopaxClass']),
        properties: propertiesOf(labels),
      }),
    );
  }
  return Object.freeze({ entities: Object.freeze(entities), otherChunks });
}

/**
 * Read one uploaded file and project its BioPAX entities. A file that decodes to no BioPAX entity
 * is still an accepted reading with an empty entity list and `otherChunks` naming what was there.
 */
export async function readBiopax(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<BiopaxReading> {
  const read = await readStructured('readBiopax', fileName, bytes, 'biopax', tenant);
  if (!read.ok) return Object.freeze({ ok: false, fileName, refusals: read.refusals });
  const projection = biopaxOf(read.chunks);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: read.formatId,
    ...projection,
    refusals: read.refusals,
  });
}
