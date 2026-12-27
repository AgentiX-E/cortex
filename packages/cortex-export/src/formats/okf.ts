/**
 * Open Knowledge Format (OKF) v0.3: a bundle of Markdown files.
 *
 * OKF defines a bundle as a directory whose `index.md` lists the concept files and whose every
 * other `.md` file carries YAML frontmatter with a non-empty `type` field; the body is Markdown and
 * relationships are ordinary Markdown links. The rules this writer enforces are the ones the spec
 * states:
 *
 * - each concept has a non-empty `type`;
 * - a concept lives at a relative path under `concepts/` that cannot escape the bundle (a `..`
 *   segment or an absolute path is refused by name) and no two concepts share a slug;
 * - `index.md` carries the bundle metadata (`okf_version: "0.3"`) and a link per concept;
 * - `sources` is a list of mappings whose `resource` key is required, with the optional
 *   `id`/`title`/`author`/`usage_count`/`last_modified` provenance signals and the sibling
 *   `usage_window`;
 * - the trust and lifecycle signals `generated {by, at?}`, `verified [{by, at}]`, `status`,
 *   `superseded_by` and `stale_after` are optional and validated before they are written;
 * - an optional `log` renders a bundle-root `log.md` with no frontmatter, dated `## YYYY-MM-DD`
 *   sections newest first.
 *
 * The frontmatter is written as simple YAML lines with double-quoted scalars produced by
 * `JSON.stringify`, which is a valid YAML double-quoted scalar: a colon or a quote in a title
 * cannot change the document's shape. `status` is written as a bare token from its closed
 * vocabulary. Timestamps are checked against the RFC 3339 date / date-time shape OKF §5 allows.
 */

import {
  ExportError,
  type Exporter,
  type OkfConcept,
  type OkfInput,
  type OkfLogEntry,
  type OkfSource,
} from '../model.js';
import { asOkf } from '../guards.js';

const SLUG = /^[A-Za-z0-9][A-Za-z0-9_./-]*$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;
const LOG_DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = new Set<string>(['draft', 'stable', 'deprecated']);

function yamlScalar(value: string): string {
  return JSON.stringify(value);
}

function checkSlug(slug: string): void {
  const segments = slug.split('/');
  if (
    !SLUG.test(slug) ||
    slug.includes('\\') ||
    segments.some((segment) => segment === '..' || segment === '.')
  ) {
    throw new ExportError('invalid-input', `concept slug "${slug}" is not a safe relative path`);
  }
}

function checkTimestamp(value: string, what: string): void {
  if (!TIMESTAMP.test(value)) {
    throw new ExportError(
      'invalid-input',
      `${what} "${value}" is not an RFC 3339 date or date-time`,
    );
  }
}

function checkPath(value: string, what: string): void {
  const bare = value.startsWith('/') ? value.slice(1) : value;
  if (
    bare.trim() === '' ||
    value.includes('\\') ||
    bare.split('/').some((segment) => segment === '..' || segment === '')
  ) {
    throw new ExportError('invalid-input', `${what} "${value}" is not a safe path`);
  }
}

function sourceLines(source: OkfSource, slug: string): string[] {
  if (source.resource.trim() === '') {
    throw new ExportError('invalid-input', `a source of concept "${slug}" has an empty resource`);
  }
  const lines = [`  - resource: ${yamlScalar(source.resource)}`];
  if (source.id !== undefined) lines.push(`    id: ${yamlScalar(source.id)}`);
  if (source.title !== undefined) lines.push(`    title: ${yamlScalar(source.title)}`);
  if (source.author !== undefined) lines.push(`    author: ${yamlScalar(source.author)}`);
  if (source.usageCount !== undefined) lines.push(`    usage_count: ${String(source.usageCount)}`);
  if (source.lastModified !== undefined) {
    checkTimestamp(source.lastModified, 'sources[].last_modified');
    lines.push(`    last_modified: ${yamlScalar(source.lastModified)}`);
  }
  return lines;
}

function trustLines(concept: OkfConcept): string[] {
  const slug = concept.slug;
  const lines: string[] = [];
  if (concept.resource !== undefined) {
    if (concept.resource.trim() === '') {
      throw new ExportError('invalid-input', `concept "${slug}" has an empty resource`);
    }
    lines.push(`resource: ${yamlScalar(concept.resource)}`);
  }
  if (concept.sources !== undefined && concept.sources.length > 0) {
    lines.push('sources:');
    for (const source of concept.sources) lines.push(...sourceLines(source, slug));
  }
  if (concept.usageWindow !== undefined) {
    const { from, to } = concept.usageWindow;
    if (from === undefined && to === undefined) {
      throw new ExportError(
        'invalid-input',
        `the usage_window of concept "${slug}" names neither from nor to`,
      );
    }
    lines.push('usage_window:');
    if (from !== undefined) {
      checkTimestamp(from, 'usage_window.from');
      lines.push(`  from: ${yamlScalar(from)}`);
    }
    if (to !== undefined) {
      checkTimestamp(to, 'usage_window.to');
      lines.push(`  to: ${yamlScalar(to)}`);
    }
  }
  if (concept.generated !== undefined) {
    if (concept.generated.by.trim() === '') {
      throw new ExportError('invalid-input', `generated.by of concept "${slug}" must be non-empty`);
    }
    lines.push('generated:');
    lines.push(`  by: ${yamlScalar(concept.generated.by)}`);
    if (concept.generated.at !== undefined) {
      checkTimestamp(concept.generated.at, 'generated.at');
      lines.push(`  at: ${yamlScalar(concept.generated.at)}`);
    }
  }
  if (concept.verified !== undefined && concept.verified.length > 0) {
    lines.push('verified:');
    for (const event of concept.verified) {
      if (event.by.trim() === '' || event.at.trim() === '') {
        throw new ExportError(
          'invalid-input',
          `a verified event of concept "${slug}" needs a non-empty by and at`,
        );
      }
      checkTimestamp(event.at, 'verified[].at');
      lines.push(`  - by: ${yamlScalar(event.by)}`);
      lines.push(`    at: ${yamlScalar(event.at)}`);
    }
  }
  if (concept.status !== undefined) {
    if (!STATUSES.has(concept.status)) {
      throw new ExportError(
        'invalid-input',
        `status "${String(concept.status)}" is not draft, stable or deprecated`,
      );
    }
    lines.push(`status: ${concept.status}`);
  }
  if (concept.supersededBy !== undefined) {
    checkPath(concept.supersededBy, 'superseded_by');
    lines.push(`superseded_by: ${yamlScalar(concept.supersededBy)}`);
  }
  if (concept.staleAfter !== undefined) {
    checkTimestamp(concept.staleAfter, 'stale_after');
    lines.push(`stale_after: ${yamlScalar(concept.staleAfter)}`);
  }
  return lines;
}

function conceptFile(concept: OkfConcept): string {
  const lines: string[] = ['---', `type: ${yamlScalar(concept.type)}`];
  if (concept.title !== undefined) lines.push(`title: ${yamlScalar(concept.title)}`);
  if (concept.description !== undefined)
    lines.push(`description: ${yamlScalar(concept.description)}`);
  lines.push(...trustLines(concept));
  if (concept.tags !== undefined && concept.tags.length > 0) {
    lines.push(`tags: [${concept.tags.map(yamlScalar).join(', ')}]`);
  }
  lines.push('---', '');
  if (concept.title !== undefined) lines.push(`# ${concept.title}`, '');
  lines.push(concept.body.replace(/\n+$/, ''), '');
  return lines.join('\n');
}

function indexFile(input: OkfInput): string {
  const bundle = input.bundle;
  const lines: string[] = ['---', 'okf_version: "0.3"'];
  if (bundle.title !== undefined) lines.push(`title: ${yamlScalar(bundle.title)}`);
  if (bundle.description !== undefined)
    lines.push(`description: ${yamlScalar(bundle.description)}`);
  if (bundle.license !== undefined) lines.push(`license: ${yamlScalar(bundle.license)}`);
  lines.push('---', '');
  lines.push(`# ${bundle.title ?? 'Knowledge bundle'}`);
  if (bundle.concepts.length > 0) lines.push('');
  for (const concept of bundle.concepts) {
    const title = concept.title ?? concept.slug;
    const suffix = concept.description === undefined ? '' : ` - ${concept.description}`;
    lines.push(`* [${title}](concepts/${concept.slug}.md)${suffix}`);
  }
  return `${lines.join('\n')}\n`;
}

function logFile(log: readonly OkfLogEntry[]): string {
  if (log.length === 0) {
    throw new ExportError('invalid-input', 'log must carry at least one dated group');
  }
  const sections: string[] = [];
  for (const group of log) {
    if (!LOG_DATE.test(group.date)) {
      throw new ExportError('invalid-input', `log date "${group.date}" is not YYYY-MM-DD`);
    }
    if (group.entries.length === 0) {
      throw new ExportError('invalid-input', `log group "${group.date}" has no entries`);
    }
    const lines = [`## ${group.date}`];
    for (const entry of group.entries) {
      if (entry.trim() === '' || /[\r\n]/.test(entry)) {
        throw new ExportError(
          'invalid-input',
          `a log entry for "${group.date}" must be one non-blank line`,
        );
      }
      lines.push(`* ${entry}`);
    }
    sections.push(lines.join('\n'));
  }
  return `${['# Directory Update Log', '', sections.join('\n\n')].join('\n')}\n`;
}

/** The OKF bundle as a map of relative paths to file contents, and its entry path. */
export function okfFiles(input: OkfInput): { files: Record<string, string>; entry: string } {
  const files: Record<string, string> = {};
  const seen = new Set<string>();
  for (const concept of input.bundle.concepts) {
    checkSlug(concept.slug);
    if (seen.has(concept.slug)) {
      throw new ExportError('invalid-input', `concept slug "${concept.slug}" is declared twice`);
    }
    seen.add(concept.slug);
    if (concept.type.trim().length === 0) {
      throw new ExportError('invalid-input', `concept "${concept.slug}" has an empty type`);
    }
    files[`concepts/${concept.slug}.md`] = conceptFile(concept);
  }
  files['index.md'] = indexFile(input);
  if (input.bundle.log !== undefined) files['log.md'] = logFile(input.bundle.log);
  return { files, entry: 'index.md' };
}

export const okfExporter: Exporter = {
  format: 'okf',
  render(input) {
    const { files, entry } = okfFiles(asOkf(input, 'okf'));
    return { files, entry, text: files[entry] as string };
  },
};
