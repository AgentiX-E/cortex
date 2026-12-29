/**
 * DSN descriptor readings: the section and parameter projections built from the `dsn` decoder's
 * chunk labels.
 *
 * ## What the reading keeps
 *
 * `cortex-io`'s DSN adapter writes one `block` chunk per INI section (`dsnElement=section`,
 * `dsnSection`) and one `symbol` chunk per descriptor parameter (`dsnElement=parameter`,
 * `dsnForm`, `dsnKey`, `dsnCategory`, optional `dsnSection`, and either `dsnValue` or
 * `dsnSecret=present`). `dsnOf` parses those labels into typed, frozen values and validates every
 * shape: the form and category are from their closed sets, a secret marker carries no value and
 * names a credential parameter, a non-secret parameter carries a value string, the chunk id
 * matches its kind and the ordinal is unique per kind. A chunk without a `dsnElement` label
 * belongs to another format sharing the upload and is counted in `otherChunks`.
 *
 * ## Credential values
 *
 * A secret parameter never carries its value: the projection records `secret: true` and leaves
 * `value` absent, so a portal page or JSON answer built from the projection cannot print a
 * credential even if the decoder's chunk labels were tampered with to add one (that shape is
 * refused by name).
 *
 * ## Refusals
 *
 * A document the reader refuses arrives as `decode-failed` refusals with no chunk. `readDsn`
 * keeps both outcomes: an accepted reading carries its structure plus any remaining refusals, a
 * refused one carries the decoder's refusals alone.
 */

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { readStructured } from './structured.js';
import type { UploadRefusal } from './upload.js';

/** The descriptor syntax a parameter was written in. */
export type DsnFormView = 'uri' | 'string' | 'ini';

/** What a parameter names: how to drive, where to reach, which catalog, credentials or options. */
export type DsnCategoryView = 'driver' | 'location' | 'database' | 'credential' | 'option';

/** One INI section header. */
export type DsnSectionView = { readonly ordinal: number; readonly name: string };

/** One descriptor parameter; a credential parameter carries `secret: true` and no value. */
export type DsnParameterView = {
  readonly ordinal: number;
  readonly form: DsnFormView;
  readonly key: string;
  readonly category: DsnCategoryView;
  readonly secret: boolean;
  readonly value?: string;
  readonly section?: string;
};

/** The projection of one decoded upload: sections, parameters and foreign chunks. */
export type DsnProjection = {
  readonly sections: readonly DsnSectionView[];
  readonly parameters: readonly DsnParameterView[];
  readonly otherChunks: number;
};

/** One DSN upload: the decoder's descriptor view, or the refusals that stopped it. */
export type DsnReading =
  | ({
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly refusals: readonly UploadRefusal[];
    } & DsnProjection)
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

const FORMS: ReadonlySet<string> = new Set(['uri', 'string', 'ini']);
const CATEGORIES: ReadonlySet<string> = new Set([
  'driver',
  'location',
  'database',
  'credential',
  'option',
]);
const SECTION_ID = /^section-([1-9]\d*)$/;
const PARAMETER_ID = /^param-([1-9]\d*)$/;

function fail(message: string): never {
  throw new Error(message);
}

function textOf(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`dsnOf received a malformed ${field}`);
  }
  return value;
}

function optionalTextOf(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return textOf(value, field);
}

function ordinalOf(id: string, pattern: RegExp, field: string): number {
  const match = pattern.exec(id);
  if (match === null) fail(`dsnOf received a malformed ${field} id`);
  return Number(match[1]);
}

function parameterOf(labels: Readonly<Record<string, string>>, id: string): DsnParameterView {
  const ordinal = ordinalOf(id, PARAMETER_ID, 'parameter');
  const form = labels['dsnForm'];
  if (form === undefined || !FORMS.has(form)) {
    fail('dsnOf received a parameter with an unknown dsnForm');
  }
  const key = textOf(labels['dsnKey'], 'dsnKey');
  const category = labels['dsnCategory'];
  if (category === undefined || !CATEGORIES.has(category)) {
    fail('dsnOf received a parameter with an unknown dsnCategory');
  }
  const secretLabel = labels['dsnSecret'];
  const valueLabel = labels['dsnValue'];
  const section = optionalTextOf(labels['dsnSection'], 'dsnSection');
  const base = {
    ordinal,
    form: form as DsnFormView,
    key,
    category: category as DsnCategoryView,
  };
  if (secretLabel !== undefined) {
    if (secretLabel !== 'present' || valueLabel !== undefined) {
      fail('dsnOf received a malformed dsnSecret');
    }
    if (category !== 'credential') {
      fail('dsnOf received a secret parameter outside the credential category');
    }
    return Object.freeze({
      ...base,
      secret: true,
      ...(section === undefined ? {} : { section }),
    });
  }
  if (valueLabel === undefined) fail('dsnOf received a parameter without a dsnValue');
  if (typeof valueLabel !== 'string') fail('dsnOf received a malformed dsnValue');
  return Object.freeze({
    ...base,
    secret: false,
    value: valueLabel,
    ...(section === undefined ? {} : { section }),
  });
}

/**
 * Project one chunk list into a DSN reading.
 *
 * Sections and parameters keep chunk order; ordinals are positive and unique per kind. Throws on
 * a malformed key, section name or id, an unknown form or category, a secret marker carrying a
 * value or outside the credential category and a duplicate ordinal.
 */
export function dsnOf(chunks: readonly NormalisedChunk[]): DsnProjection {
  const sections: DsnSectionView[] = [];
  const parameters: DsnParameterView[] = [];
  const seenSections = new Set<number>();
  const seenParameters = new Set<number>();
  let otherChunks = 0;
  for (const chunk of chunks) {
    const labels = chunk.labels ?? {};
    const element = labels['dsnElement'];
    if (element === undefined) {
      otherChunks += 1;
      continue;
    }
    if (element === 'section') {
      const name = textOf(labels['dsnSection'], 'dsnSection');
      const ordinal = ordinalOf(chunk.id, SECTION_ID, 'section');
      if (seenSections.has(ordinal)) {
        fail(`dsnOf received duplicate section ordinal "${String(ordinal)}"`);
      }
      seenSections.add(ordinal);
      sections.push(Object.freeze({ ordinal, name }));
      continue;
    }
    if (element !== 'parameter') {
      fail(`dsnOf received unknown dsnElement "${element}"`);
    }
    const parameter = parameterOf(labels, chunk.id);
    if (seenParameters.has(parameter.ordinal)) {
      fail(`dsnOf received duplicate parameter ordinal "${String(parameter.ordinal)}"`);
    }
    seenParameters.add(parameter.ordinal);
    parameters.push(parameter);
  }
  return Object.freeze({
    sections: Object.freeze(sections),
    parameters: Object.freeze(parameters),
    otherChunks,
  });
}

/**
 * Read one uploaded file and project its DSN descriptor. A file that decodes to no descriptor
 * construct is still an accepted reading with empty lists and `otherChunks` naming what was there.
 */
export async function readDsn(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<DsnReading> {
  const read = await readStructured('readDsn', fileName, bytes, 'dsn', tenant);
  if (!read.ok) return Object.freeze({ ok: false, fileName, refusals: read.refusals });
  const projection = dsnOf(read.chunks);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: read.formatId,
    ...projection,
    refusals: read.refusals,
  });
}
