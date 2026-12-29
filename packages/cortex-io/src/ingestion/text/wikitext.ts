/**
 * Wikitext (MediaWiki wikitext) reader: reads a page's source text into its structural knowledge —
 * heading-delimited sections, internal and external links, template invocations, tables and
 * list items — with the code-point span that stated each one and the named refusals malformed
 * constructs leave behind.
 *
 * ## What a wikitext page carries as knowledge
 *
 * MediaWiki wikitext is the markup Wikipedia and every MediaWiki wiki speaks. Its document
 * structure is line-oriented: a heading line opens a section (`== Title ==`, one to six equal
 * signs on both sides), a line starting with `*`, `#`, `:` or `;` is a list item, a table opens
 * with `{|` and closes with `|}`, an internal link is `[[Target|label]]` or `[[Target#fragment]]`,
 * an external link is `[https://… label]` or a bare URL, and a template invocation is
 * `{{Name|arg|key=value}}`. This reader projects exactly that structure: it never evaluates a
 * template, a parser function or an extension tag, and it never builds HTML.
 *
 * ## Literal regions and comments
 *
 * Comments (`<!-- … -->`) and the content of the literal extension tags `<nowiki>`, `<pre>` and
 * `<code>` are masked to spaces before any structural scan, keeping every offset intact, so a
 * heading, link, template or table written inside one is never read as structure. A malformed
 * comment or an unclosed literal tag is refused by name (`unclosed comment`, `unclosed nowiki`,
 * …) and its text stays masked to the end of the document, as MediaWiki treats it.
 *
 * ## Refusals
 *
 * A document always reads, except when it is blank: any prose is a valid wikitext preamble. A
 * structurally malformed construct is refused by name while the rest of the document still
 * decodes: `unclosed table`, `unclosed template`, `unclosed link`, `empty template name`,
 * `empty link target` (reported in that construction order after the masking refusals). The
 * scanner is deterministic and dependency-free; the known limits are stated in the package
 * README.
 */

import type { Span } from '../spi/contracts.js';
import type { Line } from './codepoints.js';
import { splitLines } from './codepoints.js';

/** One heading-delimited section; the preamble carries no heading and ordinal 0. */
export type WikitextSection = {
  readonly ordinal: number;
  readonly heading?: string;
  readonly level?: number;
  readonly span: Span;
};

/** One internal or external link with its target and optional label or fragment. */
export type WikitextLink = {
  readonly ordinal: number;
  readonly kind: 'internal' | 'external';
  readonly target: string;
  readonly label?: string;
  readonly fragment?: string;
  readonly span: Span;
};

/** One template argument: named (`key=value`) or positional (`value` only). */
export type WikitextArgument = {
  readonly key?: string;
  readonly value: string;
};

/** One template invocation; nested invocations are recorded separately in source order. */
export type WikitextTemplate = {
  readonly ordinal: number;
  readonly name: string;
  readonly args: readonly WikitextArgument[];
  readonly span: Span;
};

/** One table with its first caption, row count and cell count. */
export type WikitextTable = {
  readonly ordinal: number;
  readonly caption?: string;
  readonly rows: number;
  readonly cells: number;
  readonly span: Span;
};

/** What one read of a wikitext document produced. */
export type WikitextRead =
  | { readonly status: 'empty' }
  | {
      readonly status: 'document';
      readonly sections: readonly WikitextSection[];
      readonly links: readonly WikitextLink[];
      readonly templates: readonly WikitextTemplate[];
      readonly tables: readonly WikitextTable[];
      readonly listItems: number;
      readonly failures: readonly string[];
    };

type Masked = {
  readonly chars: readonly string[];
  readonly failures: readonly string[];
};

const LITERAL_TAGS = ['nowiki', 'pre', 'code'] as const;
const URL_PREFIXES = ['http://', 'https://', 'ftp://'] as const;
const URL_TERMINATORS = new Set([' ', '\t', '\n', '\r', '<', '>', '"', ']', '[', '{', '}', '|']);
const URL_TRAILING = new Set(['.', ',', ';', ':', '!', '?']);

/** Whether `cps` spells `text` (case-insensitive) starting at `at`. */
function matchesAt(cps: readonly string[], at: number, text: string): boolean {
  const chars = Array.from(text.toLowerCase());
  if (at + chars.length > cps.length) return false;
  for (let index = 0; index < chars.length; index += 1) {
    if ((cps[at + index] as string).toLowerCase() !== chars[index]) return false;
  }
  return true;
}

/** The first code-point index of `needle` at or after `from`, or -1. */
function findSequence(cps: readonly string[], from: number, needle: string): number {
  const chars = Array.from(needle);
  const last = cps.length - chars.length;
  for (let i = from; i <= last; i += 1) {
    let ok = true;
    for (let j = 0; j < chars.length; j += 1) {
      if (cps[i + j] !== chars[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

/** Mask comments and literal-tag content to spaces, preserving offsets and newlines. */
function maskRegions(cps: readonly string[]): Masked {
  const chars = [...cps];
  const failures: string[] = [];
  const blank = (from: number, to: number): void => {
    for (let index = from; index < to; index += 1) {
      if (chars[index] !== '\n') chars[index] = ' ';
    }
  };
  let i = 0;
  while (i < cps.length) {
    if (matchesAt(cps, i, '<!--')) {
      const close = findSequence(cps, i + 4, '-->');
      if (close === -1) {
        failures.push('unclosed comment');
        blank(i, cps.length);
        break;
      }
      blank(i, close + 3);
      i = close + 3;
      continue;
    }
    if (cps[i] === '<') {
      const tag = LITERAL_TAGS.find(
        (name) => matchesAt(cps, i, `<${name}>`) || matchesAt(cps, i, `<${name} `),
      );
      if (tag !== undefined) {
        const openEnd = findSequence(cps, i, '>');
        const close = openEnd === -1 ? -1 : findSequence(cps, openEnd + 1, `</${tag}>`);
        if (close === -1) {
          failures.push(`unclosed ${tag}`);
          blank(i, cps.length);
          break;
        }
        const closeEnd = close + tag.length + 3;
        blank(i, closeEnd);
        i = closeEnd;
        continue;
      }
    }
    i += 1;
  }
  return { chars, failures };
}

function headingOf(line: string): { readonly level: number; readonly title: string } | undefined {
  // `trimEnd` removes exactly the `\s` set, and unlike `/\s+$/u` it does not backtrack
  // quadratically over a long run of trailing whitespace (CodeQL js/polynomial-redos).
  const trimmed = line.trimEnd();
  let lead = 0;
  while (lead < trimmed.length && trimmed.charAt(lead) === '=') lead += 1;
  if (lead < 2 || lead > 6) return undefined;
  let trail = 0;
  let last = trimmed.length - 1;
  while (last >= 0 && trimmed.charAt(last) === '=') {
    trail += 1;
    last -= 1;
  }
  if (trail !== lead) return undefined;
  const title = trimmed.slice(lead, trimmed.length - trail).trim();
  if (title === '') return undefined;
  return { level: lead, title };
}

function sectionsOf(maskedLines: readonly Line[]): WikitextSection[] {
  const out: WikitextSection[] = [];
  type Draft = {
    readonly ordinal: number;
    readonly heading?: string;
    readonly level?: number;
    readonly first: Line;
    lastContent?: Line;
  };
  const close = (draft: Draft): void => {
    if (draft.lastContent === undefined) return;
    const span: Span = { start: draft.first.startCp, end: draft.lastContent.endCp };
    if (draft.heading === undefined) {
      out.push({ ordinal: draft.ordinal, span });
    } else {
      out.push({
        ordinal: draft.ordinal,
        heading: draft.heading,
        level: draft.level as number,
        span,
      });
    }
  };
  let open: Draft | undefined;
  let headings = 0;
  for (const line of maskedLines) {
    const heading = headingOf(line.text);
    if (heading !== undefined) {
      if (open !== undefined) close(open);
      headings += 1;
      open = {
        ordinal: headings,
        heading: heading.title,
        level: heading.level,
        first: line,
        lastContent: line,
      };
      continue;
    }
    if (open === undefined) open = { ordinal: 0, first: line };
    if (line.text.trim() !== '') open.lastContent = line;
  }
  // A non-blank document always has at least one line, so a draft is open here.
  close(open as Draft);
  return out;
}

type Range = { readonly start: number; readonly end: number };

/** Split `cps[from, to)` on a separator that sits outside nested `{{…}}` and `[[…]]`. */
function splitTopLevel(cps: readonly string[], from: number, to: number): Range[] {
  const ranges: Range[] = [];
  let depth = 0;
  let start = from;
  for (let i = from; i < to; i += 1) {
    const next = cps[i + 1] as string;
    if ((cps[i] === '{' && next === '{') || (cps[i] === '[' && next === '[')) {
      depth += 1;
      i += 1;
      continue;
    }
    if ((cps[i] === '}' && next === '}') || (cps[i] === ']' && next === ']')) {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }
    if (depth === 0 && cps[i] === '|') {
      ranges.push({ start, end: i });
      start = i + 1;
    }
  }
  ranges.push({ start, end: to });
  return ranges;
}

/** The first index of `target` in `cps[from, to)` outside nested braces or brackets, or -1. */
function topLevelIndexOf(cps: readonly string[], from: number, to: number, target: string): number {
  let depth = 0;
  for (let i = from; i < to; i += 1) {
    const next = cps[i + 1] as string;
    if ((cps[i] === '{' && next === '{') || (cps[i] === '[' && next === '[')) {
      depth += 1;
      i += 1;
      continue;
    }
    if ((cps[i] === '}' && next === '}') || (cps[i] === ']' && next === ']')) {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }
    if (depth === 0 && cps[i] === target) return i;
  }
  return -1;
}

function argumentOf(cps: readonly string[], range: Range): WikitextArgument {
  const eq = topLevelIndexOf(cps, range.start, range.end, '=');
  if (eq === -1) return { value: cps.slice(range.start, range.end).join('').trim() };
  return {
    key: cps.slice(range.start, eq).join('').trim(),
    value: cps
      .slice(eq + 1, range.end)
      .join('')
      .trim(),
  };
}

function templatesOf(cps: readonly string[], failures: string[]): WikitextTemplate[] {
  const out: WikitextTemplate[] = [];
  let i = 0;
  while (i < cps.length) {
    if (cps[i] !== '{' || cps[i + 1] !== '{') {
      i += 1;
      continue;
    }
    let depth = 0;
    let j = i;
    let close = -1;
    while (j < cps.length) {
      if (cps[j] === '{' && cps[j + 1] === '{') {
        depth += 1;
        j += 2;
        continue;
      }
      if (cps[j] === '}' && cps[j + 1] === '}') {
        depth -= 1;
        j += 2;
        if (depth === 0) {
          close = j;
          break;
        }
        continue;
      }
      j += 1;
    }
    if (close === -1) {
      failures.push('unclosed template');
      break;
    }
    const ranges = splitTopLevel(cps, i + 2, close - 2);
    const first = ranges[0] as Range;
    const name = cps.slice(first.start, first.end).join('').trim();
    if (name === '') {
      failures.push('empty template name');
    } else {
      out.push({
        ordinal: out.length + 1,
        name,
        args: ranges.slice(1).map((range) => argumentOf(cps, range)),
        span: { start: i, end: close },
      });
    }
    i += 2;
  }
  return out;
}

function urlPrefixAt(cps: readonly string[], at: number): boolean {
  return URL_PREFIXES.some((prefix) => matchesAt(cps, at, prefix));
}

function linksOf(cps: readonly string[], failures: string[]): WikitextLink[] {
  const out: WikitextLink[] = [];
  const add = (
    kind: WikitextLink['kind'],
    target: string,
    label: string,
    fragment: string | undefined,
    start: number,
    end: number,
  ): void => {
    if (kind === 'internal') {
      out.push({
        ordinal: out.length + 1,
        kind,
        target,
        ...(label === '' ? {} : { label }),
        ...(fragment === undefined ? {} : { fragment }),
        span: { start, end },
      });
    } else {
      out.push({
        ordinal: out.length + 1,
        kind,
        target,
        ...(label === '' ? {} : { label }),
        span: { start, end },
      });
    }
  };
  let i = 0;
  while (i < cps.length) {
    if (cps[i] === '[' && cps[i + 1] === '[') {
      const close = findSequence(cps, i + 2, ']]');
      if (close === -1) {
        failures.push('unclosed link');
        break;
      }
      const pipeAt = findSequence(cps, i + 2, '|');
      const hasPipe = pipeAt !== -1 && pipeAt < close;
      const targetRaw = cps
        .slice(i + 2, hasPipe ? pipeAt : close)
        .join('')
        .trim();
      const labelRaw = hasPipe
        ? cps
            .slice(pipeAt + 1, close)
            .join('')
            .trim()
        : '';
      const hashAt = targetRaw.indexOf('#');
      const target = hashAt === -1 ? targetRaw : targetRaw.slice(0, hashAt);
      const fragment = hashAt === -1 ? undefined : targetRaw.slice(hashAt + 1);
      if (target === '' && (fragment === undefined || fragment === '')) {
        failures.push('empty link target');
      } else {
        add('internal', target, labelRaw, fragment, i, close + 2);
      }
      i = close + 2;
      continue;
    }
    if (cps[i] === '[' && urlPrefixAt(cps, i + 1)) {
      const close = findSequence(cps, i + 1, ']');
      if (close === -1) {
        failures.push('unclosed link');
        break;
      }
      const inner = cps
        .slice(i + 1, close)
        .join('')
        .trim();
      const space = inner.search(/\s/u);
      const target = space === -1 ? inner : inner.slice(0, space);
      const label = space === -1 ? '' : inner.slice(space).trim();
      add('external', target, label, undefined, i, close + 1);
      i = close + 1;
      continue;
    }
    if (cps[i] === '<' && urlPrefixAt(cps, i + 1)) {
      const close = findSequence(cps, i + 1, '>');
      if (close !== -1) {
        const target = cps.slice(i + 1, close).join('');
        if (/\s/u.test(target) === false) {
          add('external', target, '', undefined, i, close + 1);
          i = close + 1;
          continue;
        }
      }
    }
    if (urlPrefixAt(cps, i)) {
      const before = i > 0 ? (cps[i - 1] as string) : '';
      if (before !== '' && /[A-Za-z0-9]/u.test(before)) {
        i += 1;
        continue;
      }
      let end = i;
      while (end < cps.length && !URL_TERMINATORS.has(cps[end] as string)) end += 1;
      while (end > i && URL_TRAILING.has(cps[end - 1] as string)) end -= 1;
      while (end > i && cps[end - 1] === ')') {
        const body = cps.slice(i, end).join('');
        const opens = body.split('(').length - 1;
        const closes = body.split(')').length - 1;
        if (closes > opens) end -= 1;
        else break;
      }
      add('external', cps.slice(i, end).join(''), '', undefined, i, end);
      i = end;
      continue;
    }
    i += 1;
  }
  return out;
}

function tableSeparators(text: string): number {
  const matches = text.match(/\|\||!!/gu);
  return matches === null ? 0 : matches.length;
}

function tablesOf(maskedLines: readonly Line[], failures: string[]): WikitextTable[] {
  const out: WikitextTable[] = [];
  let i = 0;
  while (i < maskedLines.length) {
    const line = maskedLines[i] as Line;
    if (!line.text.trimStart().startsWith('{|')) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < maskedLines.length && !(maskedLines[j] as Line).text.trimStart().startsWith('|}')) {
      j += 1;
    }
    if (j >= maskedLines.length) {
      failures.push('unclosed table');
      i += 1;
      continue;
    }
    let rows = 0;
    let cells = 0;
    let caption: string | undefined;
    for (let k = i + 1; k < j; k += 1) {
      const text = (maskedLines[k] as Line).text.trimStart();
      if (text.startsWith('|-')) {
        rows += 1;
      } else if (text.startsWith('|+')) {
        if (caption === undefined) {
          const value = text.slice(2).trim();
          if (value !== '') caption = value;
        }
      } else if (text.startsWith('|') || text.startsWith('!')) {
        cells += 1 + tableSeparators(text.slice(1));
      }
    }
    if (rows === 0 && cells > 0) rows = 1;
    out.push({
      ordinal: out.length + 1,
      ...(caption === undefined ? {} : { caption }),
      rows,
      cells,
      span: { start: line.startCp, end: (maskedLines[j] as Line).endCp },
    });
    i = j + 1;
  }
  return out;
}

function listItemsOf(maskedLines: readonly Line[]): number {
  let count = 0;
  for (const line of maskedLines) {
    if (/^[*#:;]/u.test(line.text)) count += 1;
  }
  return count;
}

/**
 * Read a wikitext document into its sections, links, templates, tables, list-item count and
 * named refusals. Structural constructors are reported in construction order: masked regions,
 * tables, templates, links.
 */
export function readWikitext(text: string): WikitextRead {
  if (text.trim() === '') return { status: 'empty' };
  const cps = Array.from(text);
  const masked = maskRegions(cps);
  const maskedLines = splitLines(masked.chars.join(''));
  const failures: string[] = [...masked.failures];
  const sections = sectionsOf(maskedLines);
  const tables = tablesOf(maskedLines, failures);
  const templates = templatesOf(masked.chars, failures);
  const links = linksOf(masked.chars, failures);
  return {
    status: 'document',
    sections,
    links,
    templates,
    tables,
    listItems: listItemsOf(maskedLines),
    failures,
  };
}

/**
 * Whether a document is noticeably wikitext: a wikitext heading line, or two of the three
 * MediaWiki-only structures (a `[[…]]` wikilink, a `{{…}}` template, a `{|…|}` table).
 * XML, HTML, JSON objects and JSON arrays, Markdown and plain prose are not claimed.
 */
export function looksLikeWikitext(text: string): boolean {
  const trimmed = text.trimStart();
  if (trimmed === '') return false;
  if (trimmed.startsWith('<?xml') || trimmed.startsWith('<!DOCTYPE')) return false;
  if (/^<[A-Za-z][A-Za-z0-9-]*(\s|>|\/)/u.test(trimmed)) return false;
  if (trimmed.startsWith('{') && !trimmed.startsWith('{{')) return false;
  if (trimmed.startsWith('[') && !trimmed.startsWith('[[')) return false;
  const masked = maskRegions(Array.from(text)).chars.join('');
  const lines = masked.split('\n');
  if (lines.some((line) => headingOf(line) !== undefined)) return true;
  let signals = 0;
  if (masked.includes('[[') && masked.includes(']]')) signals += 1;
  if (masked.includes('{{') && masked.includes('}}')) signals += 1;
  if (
    lines.some((line) => line.trimStart().startsWith('{|')) &&
    lines.some((line) => line.trimStart().startsWith('|}'))
  ) {
    signals += 1;
  }
  return signals >= 2;
}
