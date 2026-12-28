/**
 * Open Knowledge Format (OKF) v0.3 concept reader: one Markdown document with YAML frontmatter and
 * a CommonMark body, projected into the fields a consumer reads (SPEC.md §4, §5, §11.2).
 *
 * ## What the reader takes from the specification
 *
 * A concept is a UTF-8 Markdown file whose first line is `---`, whose frontmatter ends at the next
 * `---` and parses as a YAML mapping, and whose only always-required key is `type` (§4, §4.1). A
 * `README.md`, an `index.md` or a `log.md` without `type` is not a concept (§3.2), so the adapter
 * that calls this reader only claims documents that carry one. Optional families are projected
 * when present and never make a document invalid: unknown keys and unknown `type` values are
 * kept, and a null, empty string or empty list is the same as an absent key (§11.2).
 *
 * The projection keeps the specification's own names as the chunk labels, so a reader can look a
 * label up in SPEC.md without a translation table: `title`, `description`, `resource`, `tags`,
 * `status`, `superseded_by`, `stale_after`, `generated`, `verified`, `sources`, `usage_window`,
 * `runtime`, `parameters`, `computation`, `executor`, `attester`.
 *
 * ## What is computed rather than copied
 *
 * The trust tier (§5.3) is a pure function of `verified` and `generated.at`: an event is current
 * when its `at` is at or after `generated.at` (or when `generated` is absent), and the tier is
 * `human-reviewed` when a current event names a `human:` actor, `machine-confirmed` when at least
 * one current event names another actor, and `unverified` otherwise. Timestamps are the two RFC
 * 3339 forms §5 allows (a full date, or a date-time with an offset); a timestamp that does not
 * parse is never current, which is why an unparseable `generated.at` leaves no current event.
 *
 * Staleness (§5.5) is *not* computed here: it compares `stale_after` against a clock, and a
 * decoder has no clock. The raw `staleAfter` value is carried so a consumer can compare it.
 *
 * ## Lists, links and sections
 *
 * A field the specification defines as a list (`tags`, `sources`, `verified`, `parameters`)
 * accepts one item written as a scalar or mapping; a scalar `tags` value is one tag and is never
 * split at commas (§11.2). Body sections follow the same heading rule as the Markdown adapter
 * (`#`..`######` at the start of a line), and each section carries the targets of its inline
 * `[text](target)` links with the `#fragment` removed; `![alt](src)` image embeds and
 * reference-style links are not included (§6.1, see the known limit in the package README).
 */

import type { JsonMember, JsonNode } from './json.js';
import { type YamlSyntaxError, parseYamlBlock } from './yaml.js';
import type { Refusal, Span } from '../spi/contracts.js';
import { refuse } from '../adapters/shared.js';
import { sliceCodePoints, utf8Text } from './codepoints.js';
import { codePointIndex } from './markup.js';

/** The trust tiers SPEC.md §5.3 defines. */
export type OkfTrustTier = 'unverified' | 'machine-confirmed' | 'human-reviewed';

/** One `sources[]` entry that carries the required non-blank `resource`. */
export type OkfSourceRecord = {
  /** 1-based position of the entry in the written `sources` list (malformed entries keep their slot). */
  readonly ordinal: number;
  readonly id?: string;
  readonly resource: string;
  readonly title?: string;
  readonly author?: string;
  readonly usageCount?: string;
  readonly lastModified?: string;
  readonly usageFrom?: string;
  readonly usageTo?: string;
  /** Code-point span of the entry's YAML node inside the document. */
  readonly span: Span;
};

/** One body section: a heading section, or the preamble when `heading` is absent. */
export type OkfSection = {
  readonly heading?: string;
  readonly level?: number;
  readonly links: readonly string[];
  /** Code-point span from the first line of the section to its last line with content. */
  readonly span: Span;
};

/** One verification event with both `by` and `at` present (§5.2). */
export type OkfVerificationRecord = {
  readonly by: string;
  readonly at: string;
};

/** The projected frontmatter of one concept document. */
export type OkfConceptRecord = {
  readonly type: string;
  readonly title?: string;
  readonly description?: string;
  readonly resource?: string;
  readonly tags: readonly string[];
  readonly status?: string;
  readonly supersededBy?: string;
  readonly staleAfter?: string;
  readonly generatedBy?: string;
  readonly generatedAt?: string;
  readonly verified: readonly OkfVerificationRecord[];
  readonly trustTier: OkfTrustTier;
  readonly runtime?: string;
  readonly parameters: readonly string[];
  readonly computation?: string;
  readonly executorResource?: string;
  readonly executorReceipt: readonly string[];
  readonly attesterResource?: string;
  readonly usageFrom?: string;
  readonly usageTo?: string;
  readonly sources: readonly OkfSourceRecord[];
  /** Code-point span of the frontmatter block, both delimiter lines included. */
  readonly span: Span;
};

/** The reading of one OKF concept document. */
export type OkfReading = {
  readonly concept: OkfConceptRecord;
  readonly sections: readonly OkfSection[];
};

/** The reader's outcome: a reading with any per-unit refusals, or the refusal that stopped it. */
export type OkfOutcome =
  | { readonly ok: true; readonly reading: OkfReading; readonly refusals: readonly Refusal[] }
  | { readonly ok: false; readonly refusal: Refusal };

/** One line of the document with its UTF-16 range, excluding the line break. */
type TextLine = { readonly start: number; readonly end: number; readonly text: string };

const HEADING = /^(#{1,6})\s+(.+?)\s*$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/;

function linesOf(text: string): TextLine[] {
  const lines: TextLine[] = [];
  let start = 0;
  for (let index = 0; index <= text.length; index += 1) {
    if (index !== text.length && text.charCodeAt(index) !== 0x0a) continue;
    if (index === text.length && start === index) break;
    let end = index;
    if (end > start && text.charCodeAt(end - 1) === 0x0d) end -= 1;
    lines.push({ start, end, text: text.slice(start, end) });
    start = index + 1;
  }
  return lines;
}

/** The index of the closing `---` line, or -1 when there is none. */
function closingLine(lines: readonly TextLine[]): number {
  if (lines.length === 0 || (lines[0] as TextLine).text.trim() !== '---') return -1;
  for (let index = 1; index < lines.length; index += 1) {
    if ((lines[index] as TextLine).text.trim() === '---') return index;
  }
  return -1;
}

function memberOf(node: JsonNode, key: string): JsonNode | undefined {
  if (node.kind !== 'object') return undefined;
  for (const member of node.members) {
    if (member.key === key) return member.value;
  }
  return undefined;
}

/** The text of a scalar node, or undefined for a null, empty or non-scalar value. */
function scalarText(node: JsonNode | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (node.kind === 'string') return node.value.trim() === '' ? undefined : node.value;
  if (node.kind === 'number') return String(node.value);
  if (node.kind === 'boolean') return String(node.value);
  return undefined;
}

/** A scalar, or the non-empty string path of a mapping's key, as one text or undefined. */
function fieldText(node: JsonNode, key: string): string | undefined {
  return scalarText(memberOf(node, key));
}

/** A list field: a written array, or a single scalar/mapping treated as one item (§11.2). */
function listItems(node: JsonNode | undefined): readonly JsonNode[] {
  if (node === undefined) return [];
  if (node.kind === 'array') return node.items;
  if (node.kind === 'object') return [node];
  if (node.kind === 'null') return [];
  return [node];
}

function tagsOf(node: JsonNode | undefined): string[] {
  const tags: string[] = [];
  for (const item of listItems(node)) {
    if (item.kind === 'array' || item.kind === 'object' || item.kind === 'null') continue;
    const value = scalarText(item);
    if (value !== undefined) tags.push(value);
  }
  return tags;
}

function stringsOf(node: JsonNode | undefined): string[] {
  const values: string[] = [];
  for (const item of listItems(node)) {
    if (item.kind === 'array' || item.kind === 'object' || item.kind === 'null') continue;
    const value = scalarText(item);
    if (value !== undefined) values.push(value);
  }
  return values;
}

function parameterNamesOf(node: JsonNode | undefined): string[] {
  const names: string[] = [];
  for (const item of listItems(node)) {
    const name = fieldText(item, 'name');
    if (name !== undefined) names.push(name);
  }
  return names;
}

function verificationsOf(node: JsonNode | undefined): OkfVerificationRecord[] {
  const events: OkfVerificationRecord[] = [];
  for (const item of listItems(node)) {
    const by = fieldText(item, 'by');
    const at = fieldText(item, 'at');
    if (by !== undefined && at !== undefined) events.push({ by, at });
  }
  return events;
}

/** Milliseconds since the epoch for one of the two RFC 3339 forms §5 allows, else undefined. */
function timestampOf(raw: string): number | undefined {
  const date = DATE_ONLY.exec(raw);
  if (date !== null) {
    const year = Number(date[1]);
    const month = Number(date[2]);
    const day = Number(date[3]);
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (
      probe.getUTCFullYear() !== year ||
      probe.getUTCMonth() !== month - 1 ||
      probe.getUTCDate() !== day
    ) {
      return undefined;
    }
    return probe.getTime();
  }
  const stamp = DATE_TIME.exec(raw);
  if (stamp === null) return undefined;
  const year = Number(stamp[1]);
  const month = Number(stamp[2]);
  const day = Number(stamp[3]);
  const hour = Number(stamp[4]);
  const minute = Number(stamp[5]);
  const second = Number(stamp[6]);
  const offsetMinutes =
    stamp[7] !== undefined
      ? 0
      : (stamp[8] === '-' ? -1 : 1) * (Number(stamp[9]) * 60 + Number(stamp[10]));
  if (Number(stamp[9] ?? 0) > 23 || Number(stamp[10] ?? 0) > 59) return undefined;
  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day ||
    probe.getUTCHours() !== hour ||
    probe.getUTCMinutes() !== minute ||
    probe.getUTCSeconds() !== second
  ) {
    return undefined;
  }
  return probe.getTime() - offsetMinutes * 60_000;
}

/** The trust tier §5.3 defines from the events that are current for this concept. */
export function trustTierOf(
  verified: readonly OkfVerificationRecord[],
  generatedAt: string | undefined,
): OkfTrustTier {
  let current: readonly OkfVerificationRecord[];
  if (generatedAt === undefined) {
    current = verified;
  } else {
    const generated = timestampOf(generatedAt);
    if (generated === undefined) {
      current = [];
    } else {
      current = verified.filter((event) => {
        const at = timestampOf(event.at);
        return at !== undefined && at >= generated;
      });
    }
  }
  if (current.length === 0) return 'unverified';
  return current.some((event) => event.by.startsWith('human:'))
    ? 'human-reviewed'
    : 'machine-confirmed';
}

function compareCodePoints(left: string, right: string): number {
  const a = Array.from(left);
  const b = Array.from(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const one = (a[index] as string).codePointAt(0) as number;
    const two = (b[index] as string).codePointAt(0) as number;
    if (one !== two) return one - two;
  }
  return a.length - b.length;
}

/**
 * The targets of a text's inline Markdown links: `[text](target)` with the fragment removed,
 * image embeds excluded, duplicates dropped and the rest sorted by code point.
 */
export function linkTargetsOf(text: string): string[] {
  const targets = new Set<string>();
  let position = 0;
  while (position < text.length) {
    const open = text.indexOf('[', position);
    if (open === -1) break;
    const close = text.indexOf(']', open + 1);
    if (close === -1) break;
    if (text[close + 1] !== '(') {
      // Every bracket before this one closes here too, so none of them can open a link.
      position = close + 1;
      continue;
    }
    const end = text.indexOf(')', close + 2);
    if (end === -1) break;
    position = end + 1;
    if (open > 0 && text[open - 1] === '!') continue;
    const inner = text.slice(close + 2, end).trim();
    let raw: string;
    if (inner.startsWith('<')) {
      const angle = inner.indexOf('>');
      raw = angle === -1 ? inner : inner.slice(1, angle);
    } else {
      const space = inner.search(/\s/);
      raw = space === -1 ? inner : inner.slice(0, space);
    }
    const hash = raw.indexOf('#');
    const target = hash === -1 ? raw : raw.slice(0, hash);
    if (target !== '') targets.add(target);
  }
  return [...targets].sort(compareCodePoints);
}

function sectionsOf(
  text: string,
  lines: readonly TextLine[],
  bodyStart: number,
  cpAt: readonly number[],
): OkfSection[] {
  const sections: OkfSection[] = [];
  type Open = { heading?: string; level?: number; lines: TextLine[] };
  let open: Open | undefined;
  const flush = (): void => {
    if (open === undefined) return;
    let last: TextLine | undefined;
    for (const line of open.lines) {
      if (line.text.trim() !== '') last = line;
    }
    if (last === undefined) {
      open = undefined;
      return;
    }
    const first = open.lines[0] as TextLine;
    const span = { start: cpAt[first.start] as number, end: cpAt[last.end] as number };
    const slice = sliceCodePoints(text, span.start, span.end);
    const links = linkTargetsOf(slice);
    const section: OkfSection =
      open.heading === undefined
        ? { links, span }
        : { heading: open.heading, level: open.level as number, links, span };
    sections.push(section);
    open = undefined;
  };
  for (const line of lines.slice(bodyStart)) {
    const heading = HEADING.exec(line.text);
    if (heading !== null) {
      flush();
      open = {
        heading: heading[2] as string,
        level: (heading[1] as string).length,
        lines: [line],
      };
      continue;
    }
    if (open === undefined) open = { lines: [] };
    open.lines.push(line);
  }
  flush();
  return sections;
}

function failure(detail: string): OkfOutcome {
  return { ok: false, refusal: refuse('decode-failed', detail) };
}

function sourceOf(
  node: JsonNode,
  ordinal: number,
  cpAt: readonly number[],
  fmStart: number,
): OkfSourceRecord | string {
  const resource = fieldText(node, 'resource');
  if (resource === undefined) return `okf: source ${ordinal} needs a non-blank resource`;
  const id = fieldText(node, 'id');
  const title = fieldText(node, 'title');
  const author = fieldText(node, 'author');
  const usageCount = fieldText(node, 'usage_count');
  const lastModified = fieldText(node, 'last_modified');
  const window = memberOf(node, 'usage_window');
  const usageFrom = window === undefined ? undefined : fieldText(window, 'from');
  const usageTo = window === undefined ? undefined : fieldText(window, 'to');
  return {
    ordinal,
    resource,
    ...(id !== undefined ? { id } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(author !== undefined ? { author } : {}),
    ...(usageCount !== undefined ? { usageCount } : {}),
    ...(lastModified !== undefined ? { lastModified } : {}),
    ...(usageFrom !== undefined ? { usageFrom } : {}),
    ...(usageTo !== undefined ? { usageTo } : {}),
    span: { start: cpAt[fmStart + node.start] as number, end: cpAt[fmStart + node.end] as number },
  };
}

/**
 * Read one OKF concept document.
 *
 * Returns `{ok: false, refusal}` when the document cannot be read as a concept at all (no
 * frontmatter, an unclosed block, YAML outside the reader's subset, a non-mapping frontmatter, a
 * duplicate top-level key, or a missing/blank `type`), and a reading plus per-source refusals
 * otherwise.
 */
export function readOkf(text: string): OkfOutcome {
  if (text.trim() === '')
    return { ok: false, refusal: refuse('empty', 'okf source has no content') };
  const lines = linesOf(text);
  if (lines.length === 0 || (lines[0] as TextLine).text.trim() !== '---') {
    return failure('okf: the document does not start with a frontmatter line');
  }
  const closing = closingLine(lines);
  if (closing === -1) return failure('okf: the frontmatter block is not closed');
  const fmStart = (lines[1] as TextLine).start;
  const fmEnd = (lines[closing] as TextLine).start;
  const fmText = text.slice(fmStart, fmEnd);
  let root: JsonNode;
  try {
    root = parseYamlBlock(fmText);
  } catch (error) {
    return failure(`okf: frontmatter is not readable YAML: ${(error as YamlSyntaxError).message}`);
  }
  if (root.kind !== 'object') return failure('okf: the frontmatter is not a YAML mapping');
  const seen = new Set<string>();
  for (const member of root.members as readonly JsonMember[]) {
    if (seen.has(member.key)) return failure(`okf: duplicate frontmatter key "${member.key}"`);
    seen.add(member.key);
  }
  const type = fieldText(root, 'type');
  if (type === undefined) return failure('okf: the frontmatter needs a non-blank type');

  const cpAt = codePointIndex(text);
  const refusals: Refusal[] = [];
  const sources: OkfSourceRecord[] = [];
  const sourcesNode = memberOf(root, 'sources');
  let ordinal = 0;
  for (const item of listItems(sourcesNode)) {
    if (item.kind !== 'object') {
      ordinal += 1;
      refusals.push(
        refuse('decode-failed', `okf: source ${String(ordinal)} needs a non-blank resource`),
      );
      continue;
    }
    ordinal += 1;
    const projected = sourceOf(item, ordinal, cpAt, fmStart);
    if (typeof projected === 'string') {
      refusals.push(refuse('decode-failed', projected));
    } else {
      sources.push(projected);
    }
  }

  const generated = memberOf(root, 'generated');
  const generatedBy = generated === undefined ? undefined : fieldText(generated, 'by');
  const generatedAt = generated === undefined ? undefined : fieldText(generated, 'at');
  const verified = verificationsOf(memberOf(root, 'verified'));
  const usageWindow = memberOf(root, 'usage_window');
  const executor = memberOf(root, 'executor');
  const attester = memberOf(root, 'attester');
  const executorResource = executor === undefined ? undefined : fieldText(executor, 'resource');
  const attesterResource = attester === undefined ? undefined : fieldText(attester, 'resource');
  const title = fieldText(root, 'title');
  const description = fieldText(root, 'description');
  const resource = fieldText(root, 'resource');
  const status = fieldText(root, 'status');
  const supersededBy = fieldText(root, 'superseded_by');
  const staleAfter = fieldText(root, 'stale_after');
  const runtime = fieldText(root, 'runtime');
  const computation = fieldText(root, 'computation');
  const usageFrom = usageWindow === undefined ? undefined : fieldText(usageWindow, 'from');
  const usageTo = usageWindow === undefined ? undefined : fieldText(usageWindow, 'to');
  const concept: OkfConceptRecord = {
    type,
    tags: tagsOf(memberOf(root, 'tags')),
    verified,
    trustTier: trustTierOf(verified, generatedAt),
    parameters: parameterNamesOf(memberOf(root, 'parameters')),
    executorReceipt: executor === undefined ? [] : stringsOf(memberOf(executor, 'receipt')),
    sources,
    span: {
      start: cpAt[(lines[0] as TextLine).start] as number,
      end: cpAt[(lines[closing] as TextLine).end] as number,
    },
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(resource !== undefined ? { resource } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(supersededBy !== undefined ? { supersededBy } : {}),
    ...(staleAfter !== undefined ? { staleAfter } : {}),
    ...(generatedBy !== undefined ? { generatedBy } : {}),
    ...(generatedAt !== undefined ? { generatedAt } : {}),
    ...(runtime !== undefined ? { runtime } : {}),
    ...(computation !== undefined ? { computation } : {}),
    ...(executorResource !== undefined ? { executorResource } : {}),
    ...(attesterResource !== undefined ? { attesterResource } : {}),
    ...(usageFrom !== undefined ? { usageFrom } : {}),
    ...(usageTo !== undefined ? { usageTo } : {}),
  };
  const sections = sectionsOf(text, lines, closing + 1, cpAt);
  return { ok: true, reading: { concept, sections }, refusals };
}

/**
 * True when the text reads as an OKF concept document: a closed frontmatter block whose YAML maps
 * and whose `type` is a non-blank scalar. Used by the detector for content sniffing.
 */
export function hasOkfConceptHead(text: string): boolean {
  const lines = linesOf(text);
  const closing = closingLine(lines);
  if (closing === -1) return false;
  const fmText = text.slice((lines[1] as TextLine).start, (lines[closing] as TextLine).start);
  try {
    const root = parseYamlBlock(fmText);
    if (root.kind !== 'object') return false;
    return fieldText(root, 'type') !== undefined;
  } catch {
    return false;
  }
}

/** Decode UTF-8 bytes and read the concept; the decoder's single entry point. */
export function readOkfBytes(bytes: Uint8Array): OkfOutcome {
  return readOkf(utf8Text(bytes));
}
