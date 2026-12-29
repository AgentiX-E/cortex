/**
 * OKF concept readings: one concept's frontmatter, provenance sources and body sections projected
 * from the decoder's chunk labels.
 *
 * ## What the reading keeps
 *
 * `cortex-io`'s OKF adapter writes one `concept` block whose labels carry the specification's
 * fields (`okfType`, `title`, `description`, `resource`, `tags`, `status`, `supersededBy`,
 * `staleAfter`, `generatedBy`, `generatedAt`, `verifiedBy`/`verifiedAt`, `trustTier`, `runtime`,
 * `parameters`, `computation`, `executorResource`/`executorReceipt`, `attesterResource`,
 * `usageFrom`/`usageTo`), one `source` symbol per `sources[]` entry (`sourceIndex`,
 * `sourceResource` and the optional identity/provenance labels) and one section block per body
 * section (`heading`/`level` or `region: preamble`, plus `links`). This module projects those
 * labels into a deterministic reading: the concept card, sources sorted by index and the sections
 * in document order. Multi-valued labels are split on the adapter's own join (`", "`); a value
 * that may itself contain a comma keeps the adapter's joined string, because splitting it again
 * here would invent a second parser that could disagree with the decoder.
 *
 * ## Validation
 *
 * A chunk without `okfElement` that carries no `heading`, `level` or `region` label belongs to
 * another format sharing the upload and is counted in `otherChunks`. A chunk that claims
 * `okfElement=concept` or `okfElement=source` with a missing required label, an unknown element,
 * a duplicate concept or source index or a malformed section throws a named error rather than
 * being dropped silently. A reading with no concept chunk (for example an upload the portal read
 * as plain Markdown) is accepted with `concept` absent, which the page renders as its empty state.
 */

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { readStructured } from './structured.js';
import type { UploadRefusal } from './upload.js';

/** One verification event as the concept card prints it. */
export type OkfVerifiedEvent = {
  readonly by: string;
  readonly at: string;
};

/** One `sources[]` entry of an OKF concept. */
export type OkfSourceView = {
  readonly index: string;
  readonly resource: string;
  readonly id?: string;
  readonly title?: string;
  readonly author?: string;
  readonly usageCount?: string;
  readonly lastModified?: string;
  readonly usageFrom?: string;
  readonly usageTo?: string;
};

/** One body section: a heading section or the preamble before the first heading. */
export type OkfSectionView = {
  readonly heading?: string;
  readonly level?: number;
  readonly links: readonly string[];
};

/** One OKF concept as the page prints it. */
export type OkfConceptView = {
  readonly type: string;
  readonly trustTier: string;
  readonly title?: string;
  readonly description?: string;
  readonly resource?: string;
  readonly tags: readonly string[];
  readonly status?: string;
  readonly supersededBy?: string;
  readonly staleAfter?: string;
  readonly generatedBy?: string;
  readonly generatedAt?: string;
  readonly verified: readonly OkfVerifiedEvent[];
  readonly runtime?: string;
  readonly parameters: readonly string[];
  readonly computation?: string;
  readonly executorResource?: string;
  readonly executorReceipt: readonly string[];
  readonly attesterResource?: string;
  readonly usageFrom?: string;
  readonly usageTo?: string;
};

/** The OKF concept elements projected out of one chunk list. */
export type OkfProjection = {
  readonly concept?: OkfConceptView;
  readonly sources: readonly OkfSourceView[];
  readonly sections: readonly OkfSectionView[];
  /** Chunks that carried no OKF concept, source or section label. */
  readonly otherChunks: number;
};

/** An upload projected as an OKF concept, or the ingest refusals that stopped it. */
export type OkfReading =
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly concept?: OkfConceptView;
      readonly sources: readonly OkfSourceView[];
      readonly sections: readonly OkfSectionView[];
      readonly otherChunks: number;
      readonly refusals: readonly UploadRefusal[];
    }
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

const TRUST_TIERS: ReadonlySet<string> = new Set([
  'unverified',
  'machine-confirmed',
  'human-reviewed',
]);

function optionalString(labels: Readonly<Record<string, string>>, key: string): string | undefined {
  const value = labels[key];
  return value === undefined || value.trim() === '' ? undefined : value;
}

function splitList(value: string | undefined): readonly string[] {
  return value === undefined || value.trim() === '' ? [] : value.split(', ');
}

function verifiedOf(labels: Readonly<Record<string, string>>): readonly OkfVerifiedEvent[] {
  const by = splitList(labels['verifiedBy']);
  const at = splitList(labels['verifiedAt']);
  if (by.length !== at.length) {
    throw new Error('okfOf needs verifiedBy and verifiedAt to list the same number of events');
  }
  return Object.freeze(by.map((actor, position) => ({ by: actor, at: at[position] as string })));
}

function conceptOf(labels: Readonly<Record<string, string>>): OkfConceptView {
  const type = optionalString(labels, 'okfType');
  if (type === undefined) {
    throw new Error('okfOf needs every concept to carry a non-blank okfType');
  }
  const trustTier = labels['trustTier'];
  if (trustTier === undefined || !TRUST_TIERS.has(trustTier)) {
    throw new Error(
      'okfOf needs every concept trustTier to be unverified, machine-confirmed or human-reviewed',
    );
  }
  const title = optionalString(labels, 'title');
  const description = optionalString(labels, 'description');
  const resource = optionalString(labels, 'resource');
  const status = optionalString(labels, 'status');
  const supersededBy = optionalString(labels, 'supersededBy');
  const staleAfter = optionalString(labels, 'staleAfter');
  const generatedBy = optionalString(labels, 'generatedBy');
  const generatedAt = optionalString(labels, 'generatedAt');
  const runtime = optionalString(labels, 'runtime');
  const computation = optionalString(labels, 'computation');
  const executorResource = optionalString(labels, 'executorResource');
  const attesterResource = optionalString(labels, 'attesterResource');
  const usageFrom = optionalString(labels, 'usageFrom');
  const usageTo = optionalString(labels, 'usageTo');
  return Object.freeze({
    type,
    trustTier,
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(resource === undefined ? {} : { resource }),
    tags: splitList(labels['tags']),
    ...(status === undefined ? {} : { status }),
    ...(supersededBy === undefined ? {} : { supersededBy }),
    ...(staleAfter === undefined ? {} : { staleAfter }),
    ...(generatedBy === undefined ? {} : { generatedBy }),
    ...(generatedAt === undefined ? {} : { generatedAt }),
    verified: verifiedOf(labels),
    ...(runtime === undefined ? {} : { runtime }),
    parameters: splitList(labels['parameters']),
    ...(computation === undefined ? {} : { computation }),
    ...(executorResource === undefined ? {} : { executorResource }),
    executorReceipt: splitList(labels['executorReceipt']),
    ...(attesterResource === undefined ? {} : { attesterResource }),
    ...(usageFrom === undefined ? {} : { usageFrom }),
    ...(usageTo === undefined ? {} : { usageTo }),
  });
}

function sourceOf(labels: Readonly<Record<string, string>>): OkfSourceView {
  const index = labels['sourceIndex'];
  if (index === undefined || !/^\d+$/.test(index.trim())) {
    throw new Error('okfOf needs every source to carry a positive integer sourceIndex');
  }
  const resource = optionalString(labels, 'sourceResource');
  if (resource === undefined) {
    throw new Error('okfOf needs every source to carry a non-blank sourceResource');
  }
  const id = optionalString(labels, 'sourceId');
  const title = optionalString(labels, 'sourceTitle');
  const author = optionalString(labels, 'sourceAuthor');
  const usageCount = optionalString(labels, 'sourceUsageCount');
  const lastModified = optionalString(labels, 'sourceLastModified');
  const usageFrom = optionalString(labels, 'sourceUsageFrom');
  const usageTo = optionalString(labels, 'sourceUsageTo');
  return Object.freeze({
    index,
    resource,
    ...(id === undefined ? {} : { id }),
    ...(title === undefined ? {} : { title }),
    ...(author === undefined ? {} : { author }),
    ...(usageCount === undefined ? {} : { usageCount }),
    ...(lastModified === undefined ? {} : { lastModified }),
    ...(usageFrom === undefined ? {} : { usageFrom }),
    ...(usageTo === undefined ? {} : { usageTo }),
  });
}

function sectionOf(labels: Readonly<Record<string, string>>): OkfSectionView | undefined {
  const region = labels['region'];
  if (region !== undefined) {
    if (region !== 'preamble') throw new Error(`okfOf received unknown region "${region}"`);
    return Object.freeze({ links: splitList(labels['links']) });
  }
  const heading = labels['heading'];
  const level = labels['level'];
  if (heading === undefined && level === undefined) return undefined;
  if (heading === undefined || heading.trim() === '') {
    throw new Error('okfOf needs every section heading to be non-blank');
  }
  if (level === undefined || !/^[1-6]$/.test(level)) {
    throw new Error('okfOf needs every section heading level to be an integer from 1 to 6');
  }
  return Object.freeze({ heading, level: Number(level), links: splitList(labels['links']) });
}

/**
 * Project one chunk list into an OKF concept reading.
 *
 * Sources are sorted by their numeric index and sections keep document order; `otherChunks`
 * counts chunks that carry no OKF concept, source or section label. Throws on a malformed concept
 * or source chunk, a duplicate concept chunk or a duplicate source index.
 */
export function okfOf(chunks: readonly NormalisedChunk[]): OkfProjection {
  let concept: OkfConceptView | undefined;
  const sources: OkfSourceView[] = [];
  const seenSources = new Set<string>();
  const sections: OkfSectionView[] = [];
  let seenPreamble = false;
  let otherChunks = 0;
  for (const chunk of chunks) {
    const labels = chunk.labels ?? {};
    const element = labels['okfElement'];
    if (element === undefined) {
      const section = sectionOf(labels);
      if (section === undefined) {
        otherChunks += 1;
        continue;
      }
      if (labels['region'] !== undefined) {
        if (seenPreamble) throw new Error('okfOf received a duplicate preamble section');
        seenPreamble = true;
      }
      sections.push(section);
      continue;
    }
    if (element === 'concept') {
      if (concept !== undefined) throw new Error('okfOf received a duplicate concept chunk');
      concept = conceptOf(labels);
      continue;
    }
    if (element === 'source') {
      const source = sourceOf(labels);
      if (seenSources.has(source.index)) {
        throw new Error(`okfOf received duplicate source index "${source.index}"`);
      }
      seenSources.add(source.index);
      sources.push(source);
      continue;
    }
    throw new Error(`okfOf received unknown okfElement "${element}"`);
  }
  return Object.freeze({
    ...(concept === undefined ? {} : { concept }),
    sources: Object.freeze(
      [...sources].sort((left, right) => Number(left.index) - Number(right.index)),
    ),
    sections: Object.freeze(sections),
    otherChunks,
  });
}

/**
 * Read one uploaded file and project its OKF concept. A file that decodes to no concept is still
 * an accepted reading with `concept` absent and `otherChunks` naming what was there.
 */
export async function readOkf(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<OkfReading> {
  const read = await readStructured('readOkf', fileName, bytes, 'okf', tenant);
  if (!read.ok) return Object.freeze({ ok: false, fileName, refusals: read.refusals });
  const projection = okfOf(read.chunks);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: read.formatId,
    ...(projection.concept === undefined ? {} : { concept: projection.concept }),
    sources: projection.sources,
    sections: projection.sections,
    otherChunks: projection.otherChunks,
    refusals: read.refusals,
  });
}
