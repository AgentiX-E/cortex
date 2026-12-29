/**
 * Wikitext readings: the section, link, template and table projections built from the `wikitext`
 * decoder's chunk labels.
 *
 * ## What the reading keeps
 *
 * `cortex-io`'s wikitext adapter writes one `block` chunk per heading-delimited section
 * (`heading`/`level`, or `region: preamble`) and one `symbol` chunk per `[[link]]`,
 * `{{template}}` and `{| table |}` (`wikitextElement` plus its own fields). `wikitextOf` parses
 * those labels into typed, frozen values and validates every shape: a section id matches its
 * labels, a link kind is `internal` or `external`, a template argument list is a JSON array whose
 * length agrees with `wikitextArgumentCount`, table rows and cells are non-negative integers and
 * ordinals are positive and unique per element kind. A chunk without either label group belongs
 * to another format sharing the upload and is counted in `otherChunks`. A malformed label, id or
 * argument list throws a named `wikitextOf` error rather than being dropped silently.
 *
 * ## Refusals
 *
 * A document the reader refuses arrives as `decode-failed` refusals with no chunk. `readWikitext`
 * keeps both outcomes: an accepted reading carries its structure plus any remaining refusals, a
 * refused one carries the decoder's refusals alone.
 */

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { readStructured } from './structured.js';
import type { UploadRefusal } from './upload.js';

/** One wikitext section: the preamble or one heading-delimited section. */
export type WikitextSectionView =
  | { readonly kind: 'preamble'; readonly ordinal: 0 }
  | {
      readonly kind: 'heading';
      readonly ordinal: number;
      readonly heading: string;
      readonly level: number;
    };

/** One wikitext link with its target and optional label or fragment. */
export type WikitextLinkView = {
  readonly ordinal: number;
  readonly kind: 'internal' | 'external';
  readonly target: string;
  readonly label?: string;
  readonly fragment?: string;
};

/** One template argument: a named or positional value. */
export type WikitextArgumentView = { readonly key?: string; readonly value: string };

/** One template invocation with its arguments. */
export type WikitextTemplateView = {
  readonly ordinal: number;
  readonly name: string;
  readonly arguments: readonly WikitextArgumentView[];
};

/** One table with its row and cell counts and optional caption. */
export type WikitextTableView = {
  readonly ordinal: number;
  readonly rows: number;
  readonly cells: number;
  readonly caption?: string;
};

/** The projection of one decoded upload: sections, links, templates, tables and foreign chunks. */
export type WikitextProjection = {
  readonly sections: readonly WikitextSectionView[];
  readonly links: readonly WikitextLinkView[];
  readonly templates: readonly WikitextTemplateView[];
  readonly tables: readonly WikitextTableView[];
  readonly otherChunks: number;
};

/** One wikitext upload: the decoder's structural view, or the refusals that stopped it. */
export type WikitextReading =
  | ({
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly refusals: readonly UploadRefusal[];
    } & WikitextProjection)
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

const LINK_KINDS: ReadonlySet<string> = new Set(['internal', 'external']);
const COUNT = /^(0|[1-9]\d*)$/;
const LEVEL = /^[2-6]$/;
const ELEMENT_ID: Readonly<Record<string, RegExp>> = {
  link: /^link-([1-9]\d*)$/,
  template: /^template-([1-9]\d*)$/,
  table: /^table-([1-9]\d*)$/,
};
const SECTION_ID = /^section-([1-9]\d*)$/;

function fail(message: string): never {
  throw new Error(message);
}

function recordOf(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`wikitextOf received a malformed ${field}`);
  }
  return value as Record<string, unknown>;
}

function stringOf(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(`wikitextOf received a malformed ${field}`);
  return value;
}

function textOf(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`wikitextOf received a malformed ${field}`);
  }
  return value;
}

function optionalTextOf(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return textOf(value, field);
}

function optionalStringOf(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return stringOf(value, field);
}

function countOf(value: unknown, field: string): number {
  if (typeof value !== 'string' || !COUNT.test(value)) {
    fail(`wikitextOf received a malformed ${field}`);
  }
  return Number(value);
}

function ordinalOf(id: string, pattern: RegExp, field: string): number {
  const match = pattern.exec(id);
  if (match === null) fail(`wikitextOf received a malformed ${field} id`);
  return Number(match[1]);
}

function parseJson(text: string | undefined, field: string): unknown {
  if (text === undefined || text.trim() === '') {
    fail(`wikitextOf needs every construct to carry a non-blank ${field}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fail(`wikitextOf received a malformed ${field}`);
  }
}

function sectionOf(labels: Readonly<Record<string, string>>, id: string): WikitextSectionView {
  const region = labels['region'];
  const heading = labels['heading'];
  const level = labels['level'];
  if (region !== undefined) {
    if (
      region !== 'preamble' ||
      heading !== undefined ||
      level !== undefined ||
      id !== 'preamble'
    ) {
      fail('wikitextOf received a malformed preamble section');
    }
    return Object.freeze({ kind: 'preamble' as const, ordinal: 0 as const });
  }
  if (heading === undefined || level === undefined) {
    fail('wikitextOf received a malformed heading section');
  }
  if (!LEVEL.test(level)) fail('wikitextOf received a malformed section level');
  const ordinal = ordinalOf(id, SECTION_ID, 'section');
  return Object.freeze({
    kind: 'heading' as const,
    ordinal,
    heading: textOf(heading, 'heading'),
    level: Number(level),
  });
}

function argumentOf(value: unknown): WikitextArgumentView {
  const record = recordOf(value, 'argument');
  for (const key of Object.keys(record)) {
    if (key !== 'key' && key !== 'value') fail('wikitextOf received a malformed argument');
  }
  if (!('value' in record)) fail('wikitextOf received a malformed argument');
  const argumentValue = stringOf(record['value'], 'argument');
  if (record['key'] === undefined) {
    return Object.freeze({ value: argumentValue });
  }
  return Object.freeze({ key: textOf(record['key'], 'argument'), value: argumentValue });
}

function linkOf(labels: Readonly<Record<string, string>>, id: string): WikitextLinkView {
  const ordinal = ordinalOf(id, ELEMENT_ID['link'] as RegExp, 'link');
  const kind = labels['wikitextLinkKind'];
  if (kind === undefined || !LINK_KINDS.has(kind)) {
    fail('wikitextOf received a link with an unknown wikitextLinkKind');
  }
  const target = stringOf(labels['wikitextTarget'], 'wikitextTarget');
  const label = optionalStringOf(labels['wikitextLabel'], 'wikitextLabel');
  const fragment = optionalStringOf(labels['wikitextFragment'], 'wikitextFragment');
  return Object.freeze({
    ordinal,
    kind: kind as WikitextLinkView['kind'],
    target,
    ...(label === undefined ? {} : { label }),
    ...(fragment === undefined ? {} : { fragment }),
  });
}

function templateOf(labels: Readonly<Record<string, string>>, id: string): WikitextTemplateView {
  const ordinal = ordinalOf(id, ELEMENT_ID['template'] as RegExp, 'template');
  const name = textOf(labels['wikitextTemplate'], 'wikitextTemplate');
  const parsed = parseJson(labels['wikitextArguments'], 'wikitextArguments');
  if (!Array.isArray(parsed)) fail('wikitextOf received a malformed wikitextArguments');
  const count = countOf(labels['wikitextArgumentCount'], 'wikitextArgumentCount');
  if (count !== parsed.length) {
    fail('wikitextOf received a wikitextArgumentCount that disagrees with wikitextArguments');
  }
  const args = Object.freeze(parsed.map((item) => argumentOf(item)));
  return Object.freeze({ ordinal, name, arguments: args });
}

function tableOf(labels: Readonly<Record<string, string>>, id: string): WikitextTableView {
  const ordinal = ordinalOf(id, ELEMENT_ID['table'] as RegExp, 'table');
  const rows = countOf(labels['wikitextRows'], 'wikitextRows');
  const cells = countOf(labels['wikitextCells'], 'wikitextCells');
  const caption = optionalTextOf(labels['wikitextCaption'], 'wikitextCaption');
  return Object.freeze({
    ordinal,
    rows,
    cells,
    ...(caption === undefined ? {} : { caption }),
  });
}

/**
 * Project one chunk list into a wikitext reading.
 *
 * Sections keep chunk order; links, templates and tables keep chunk order and require a positive
 * unique ordinal per kind. Throws on a malformed label, id or argument list, an unknown element or
 * link kind and a duplicate ordinal.
 */
export function wikitextOf(chunks: readonly NormalisedChunk[]): WikitextProjection {
  const sections: WikitextSectionView[] = [];
  const links: WikitextLinkView[] = [];
  const templates: WikitextTemplateView[] = [];
  const tables: WikitextTableView[] = [];
  const seen: Record<string, Set<number>> = {
    link: new Set(),
    template: new Set(),
    table: new Set(),
  };
  let otherChunks = 0;
  for (const chunk of chunks) {
    const labels = chunk.labels ?? {};
    const element = labels['wikitextElement'];
    if (element === undefined) {
      if (
        labels['heading'] === undefined &&
        labels['level'] === undefined &&
        labels['region'] === undefined
      ) {
        otherChunks += 1;
        continue;
      }
      sections.push(sectionOf(labels, chunk.id));
      continue;
    }
    if (!(element in ELEMENT_ID)) {
      fail(`wikitextOf received unknown wikitextElement "${element}"`);
    }
    let ordinal: number;
    if (element === 'link') {
      const link = linkOf(labels, chunk.id);
      links.push(link);
      ordinal = link.ordinal;
    } else if (element === 'template') {
      const template = templateOf(labels, chunk.id);
      templates.push(template);
      ordinal = template.ordinal;
    } else {
      const table = tableOf(labels, chunk.id);
      tables.push(table);
      ordinal = table.ordinal;
    }
    const kindSeen = seen[element] as Set<number>;
    if (kindSeen.has(ordinal)) {
      fail(`wikitextOf received duplicate ${element} ordinal "${String(ordinal)}"`);
    }
    kindSeen.add(ordinal);
  }
  return Object.freeze({
    sections: Object.freeze(sections),
    links: Object.freeze(links),
    templates: Object.freeze(templates),
    tables: Object.freeze(tables),
    otherChunks,
  });
}

/**
 * Read one uploaded file and project its wikitext structure. A file that decodes to no wikitext
 * construct is still an accepted reading with empty lists and `otherChunks` naming what was there.
 */
export async function readWikitext(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<WikitextReading> {
  const read = await readStructured('readWikitext', fileName, bytes, 'wikitext', tenant);
  if (!read.ok) return Object.freeze({ ok: false, fileName, refusals: read.refusals });
  const projection = wikitextOf(read.chunks);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: read.formatId,
    ...projection,
    refusals: read.refusals,
  });
}
