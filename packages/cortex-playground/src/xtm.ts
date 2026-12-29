/**
 * XTM topic map readings: the topics, names, variants, occurrences and associations projected from
 * the `xtm` decoder's chunk labels.
 *
 * ## What the reading keeps
 *
 * `cortex-io`'s XTM adapter writes one `block` chunk for the `topicMap` document element
 * (`xtmElement=topicMap`, `xtmVersion`, optional `xtmItemIdentities` and `xtmMergeMaps`), one
 * `symbol` chunk per topic (`xtmElement=topic`, `xtmIndex`, optional `xtmId`, identity arrays,
 * types, names and occurrences) and one per association (`xtmElement=association`, `xtmIndex`,
 * types, roles and optional scope). `xtmOf` parses those labels into a typed, deterministic view
 * and validates every shape: a reference is one of `topic`, `si` or `sl`, and a name, variant,
 * occurrence, role, topic, association and document carries exactly the keys the adapter states.
 * A chunk without `xtmElement` belongs to another format sharing the upload and is counted in
 * `otherChunks`. A malformed label, an unknown element or reference kind, a duplicate document,
 * topic or association index throws a named `xtmOf` error rather than being dropped silently.
 *
 * ## Refusals
 *
 * A document the reader refuses arrives as `decode-failed` refusals with no chunk. `readXtm` keeps
 * both outcomes: an accepted reading carries its topics and associations plus any remaining
 * refusals, a refused one carries the decoder's refusals alone.
 */

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { readStructured } from './structured.js';
import type { UploadRefusal } from './upload.js';

/** The XTM version a document declared. */
export type XtmVersionView = '2.0' | '2.1';

/** How a topic is referenced: by `id`/subject identifier or by subject locator. */
export type XtmRefKindView = 'topic' | 'si' | 'sl';

/** One topic reference with its resolved IRI. */
export type XtmRefView = {
  readonly k: XtmRefKindView;
  readonly v: string;
};

/** A variant name of a topic name. */
export type XtmVariantView = {
  readonly value: string;
  readonly datatype: string;
  readonly scope: readonly XtmRefView[];
};

/** A topic name with its type, scope and variants. */
export type XtmNameView = {
  readonly value: string;
  readonly types: readonly XtmRefView[];
  readonly scope: readonly XtmRefView[];
  readonly variants: readonly XtmVariantView[];
};

/** An occurrence of a topic. */
export type XtmOccurrenceView = {
  readonly value: string;
  readonly datatype: string;
  readonly types: readonly XtmRefView[];
  readonly scope: readonly XtmRefView[];
};

/** A topic with its identities, types, names and occurrences. */
export type XtmTopicView = {
  readonly ordinal: number;
  readonly element: 'topic';
  readonly id?: string;
  readonly itemIdentities: readonly string[];
  readonly subjectIdentifiers: readonly string[];
  readonly subjectLocators: readonly string[];
  readonly types: readonly XtmRefView[];
  readonly names: readonly XtmNameView[];
  readonly occurrences: readonly XtmOccurrenceView[];
};

/** A role of an association: its type and the topic playing it. */
export type XtmRoleView = {
  readonly types: readonly XtmRefView[];
  readonly player: XtmRefView;
};

/** An association with its type, scope and roles. */
export type XtmAssociationView = {
  readonly ordinal: number;
  readonly element: 'association';
  readonly types: readonly XtmRefView[];
  readonly scope: readonly XtmRefView[];
  readonly roles: readonly XtmRoleView[];
};

/** The projection of one decoded upload: the document fields, topics, associations and foreign chunks. */
export type XtmProjection = {
  readonly version?: XtmVersionView;
  readonly itemIdentities: readonly string[];
  readonly mergeMaps: readonly string[];
  readonly topics: readonly XtmTopicView[];
  readonly associations: readonly XtmAssociationView[];
  readonly otherChunks: number;
};

/** One XTM upload: the decoder's chunk view, or the refusals that stopped it. */
export type XtmReading =
  | ({
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly refusals: readonly UploadRefusal[];
    } & XtmProjection)
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

const VERSIONS: ReadonlySet<string> = new Set(['2.0', '2.1']);
const REF_KINDS: ReadonlySet<string> = new Set(['topic', 'si', 'sl']);
const ORDINAL = /^[1-9]\d*$/;

function fail(message: string): never {
  throw new Error(message);
}

function recordOf(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`xtmOf received a malformed ${field}`);
  }
  return value as Record<string, unknown>;
}

function arrayOf(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) fail(`xtmOf received a malformed ${field}`);
  return value;
}

function stringOf(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(`xtmOf received a malformed ${field}`);
  return value;
}

function textOf(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`xtmOf received a malformed ${field}`);
  }
  return value;
}

function optionalTextOf(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return textOf(value, field);
}

function exactKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  field: string,
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of required) {
    if (!(key in record)) fail(`xtmOf received a malformed ${field}`);
  }
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) fail(`xtmOf received a malformed ${field}`);
  }
}

function parseJson(text: string | undefined, field: string): unknown {
  if (text === undefined || text.trim() === '') {
    fail(`xtmOf needs every construct to carry a non-blank ${field}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fail(`xtmOf received a malformed ${field}`);
  }
}

function jsonArrayOf(text: string | undefined, field: string): readonly unknown[] {
  if (text === undefined) return [];
  return arrayOf(parseJson(text, field), field);
}

function refOf(value: unknown, field: string): XtmRefView {
  const record = recordOf(value, field);
  exactKeys(record, ['k', 'v'], [], field);
  const kind = record['k'];
  if (typeof kind !== 'string' || !REF_KINDS.has(kind)) {
    fail(`xtmOf received an unknown reference kind in ${field}`);
  }
  return Object.freeze({ k: kind as XtmRefKindView, v: textOf(record['v'], field) });
}

function refsOf(value: unknown, field: string): readonly XtmRefView[] {
  return Object.freeze(arrayOf(value, field).map((item) => refOf(item, field)));
}

function refsLabel(text: string | undefined, field: string): readonly XtmRefView[] {
  return refsOf(jsonArrayOf(text, field), field);
}

function stringsLabel(text: string | undefined, field: string): readonly string[] {
  return Object.freeze(jsonArrayOf(text, field).map((item) => textOf(item, field)));
}

function variantOf(value: unknown): XtmVariantView {
  const record = recordOf(value, 'variant');
  exactKeys(record, ['value', 'datatype', 'scope'], [], 'variant');
  return Object.freeze({
    value: stringOf(record['value'], 'variant'),
    datatype: textOf(record['datatype'], 'variant'),
    scope: refsOf(record['scope'], 'variant'),
  });
}

function nameOf(value: unknown): XtmNameView {
  const record = recordOf(value, 'name');
  exactKeys(record, ['value', 'types', 'scope', 'variants'], [], 'name');
  return Object.freeze({
    value: stringOf(record['value'], 'name'),
    types: refsOf(record['types'], 'name'),
    scope: refsOf(record['scope'], 'name'),
    variants: Object.freeze(arrayOf(record['variants'], 'name').map((item) => variantOf(item))),
  });
}

function occurrenceOf(value: unknown): XtmOccurrenceView {
  const record = recordOf(value, 'occurrence');
  exactKeys(record, ['value', 'datatype', 'types', 'scope'], [], 'occurrence');
  return Object.freeze({
    value: stringOf(record['value'], 'occurrence'),
    datatype: textOf(record['datatype'], 'occurrence'),
    types: refsOf(record['types'], 'occurrence'),
    scope: refsOf(record['scope'], 'occurrence'),
  });
}

function roleOf(value: unknown): XtmRoleView {
  const record = recordOf(value, 'role');
  exactKeys(record, ['types', 'player'], [], 'role');
  return Object.freeze({
    types: refsOf(record['types'], 'role'),
    player: refOf(record['player'], 'role'),
  });
}

function ordinalOf(labels: Readonly<Record<string, string>>): number {
  const index = labels['xtmIndex'];
  if (index === undefined || !ORDINAL.test(index)) {
    fail('xtmOf received a construct with an invalid xtmIndex');
  }
  return Number(index);
}

function versionOf(labels: Readonly<Record<string, string>>): XtmVersionView {
  const version = labels['xtmVersion'];
  if (version === undefined || !VERSIONS.has(version)) {
    fail('xtmOf received an XTM document with an unknown xtmVersion');
  }
  return version as XtmVersionView;
}

function topicOf(labels: Readonly<Record<string, string>>): XtmTopicView {
  const ordinal = ordinalOf(labels);
  const id = optionalTextOf(labels['xtmId'], 'xtmId');
  return Object.freeze({
    ordinal,
    element: 'topic',
    ...(id === undefined ? {} : { id }),
    itemIdentities: stringsLabel(labels['xtmItemIdentities'], 'xtmItemIdentities'),
    subjectIdentifiers: stringsLabel(labels['xtmSubjectIdentifiers'], 'xtmSubjectIdentifiers'),
    subjectLocators: stringsLabel(labels['xtmSubjectLocators'], 'xtmSubjectLocators'),
    types: refsLabel(labels['xtmTypes'], 'xtmTypes'),
    names: Object.freeze(jsonArrayOf(labels['xtmNames'], 'xtmNames').map((item) => nameOf(item))),
    occurrences: Object.freeze(
      jsonArrayOf(labels['xtmOccurrences'], 'xtmOccurrences').map((item) => occurrenceOf(item)),
    ),
  });
}

function associationOf(labels: Readonly<Record<string, string>>): XtmAssociationView {
  const ordinal = ordinalOf(labels);
  return Object.freeze({
    ordinal,
    element: 'association',
    types: refsLabel(labels['xtmTypes'], 'xtmTypes'),
    scope: refsLabel(labels['xtmScope'], 'xtmScope'),
    roles: Object.freeze(jsonArrayOf(labels['xtmRoles'], 'xtmRoles').map((item) => roleOf(item))),
  });
}

/**
 * Project one chunk list into an XTM reading.
 *
 * Topics and associations keep chunk order; `otherChunks` counts chunks without an `xtmElement`
 * label. Throws on a malformed label or construct shape, an unknown element, version or reference
 * kind, a duplicate document chunk, or a duplicate topic or association index.
 */
export function xtmOf(chunks: readonly NormalisedChunk[]): XtmProjection {
  let version: XtmVersionView | undefined;
  let documentSeen = false;
  let itemIdentities: readonly string[] = Object.freeze([]);
  let mergeMaps: readonly string[] = Object.freeze([]);
  const topics: XtmTopicView[] = [];
  const associations: XtmAssociationView[] = [];
  const seenTopics = new Set<number>();
  const seenAssociations = new Set<number>();
  let otherChunks = 0;
  for (const chunk of chunks) {
    const labels = chunk.labels ?? {};
    const element = labels['xtmElement'];
    if (element === undefined) {
      otherChunks += 1;
      continue;
    }
    if (element === 'topicMap') {
      if (documentSeen) fail('xtmOf received a duplicate topicMap chunk');
      documentSeen = true;
      version = versionOf(labels);
      itemIdentities = stringsLabel(labels['xtmItemIdentities'], 'xtmItemIdentities');
      mergeMaps = stringsLabel(labels['xtmMergeMaps'], 'xtmMergeMaps');
    } else if (element === 'topic') {
      const topic = topicOf(labels);
      if (seenTopics.has(topic.ordinal)) {
        fail(`xtmOf received duplicate topic index "${String(topic.ordinal)}"`);
      }
      seenTopics.add(topic.ordinal);
      topics.push(topic);
    } else if (element === 'association') {
      const association = associationOf(labels);
      if (seenAssociations.has(association.ordinal)) {
        fail(`xtmOf received duplicate association index "${String(association.ordinal)}"`);
      }
      seenAssociations.add(association.ordinal);
      associations.push(association);
    } else {
      fail(`xtmOf received unknown xtmElement "${element}"`);
    }
  }
  return Object.freeze({
    ...(version === undefined ? {} : { version }),
    itemIdentities,
    mergeMaps,
    topics: Object.freeze(topics),
    associations: Object.freeze(associations),
    otherChunks,
  });
}

/**
 * Read one uploaded file and project its XTM topics and associations. A file that decodes to no
 * XTM construct is still an accepted reading with empty lists and `otherChunks` naming what was
 * there.
 */
export async function readXtm(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<XtmReading> {
  const read = await readStructured('readXtm', fileName, bytes, 'xtm', tenant);
  if (!read.ok) return Object.freeze({ ok: false, fileName, refusals: read.refusals });
  const projection = xtmOf(read.chunks);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: read.formatId,
    ...projection,
    refusals: read.refusals,
  });
}
