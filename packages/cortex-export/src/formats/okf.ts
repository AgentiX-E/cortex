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
 * - `index.md` carries the bundle metadata and a link per concept.
 *
 * The frontmatter is written as simple YAML lines with double-quoted scalars produced by
 * `JSON.stringify`, which is a valid YAML double-quoted scalar: a colon or a quote in a title
 * cannot change the document's shape. The writer emits YAML v1.2-compatible flow lists for tags.
 */

import { ExportError, type Exporter, type OkfConcept, type OkfInput } from '../model.js';
import { asOkf } from '../guards.js';

const SLUG = /^[A-Za-z0-9][A-Za-z0-9_./-]*$/;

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

function conceptFile(concept: OkfConcept): string {
  const lines: string[] = ['---', `type: ${yamlScalar(concept.type)}`];
  if (concept.title !== undefined) lines.push(`title: ${yamlScalar(concept.title)}`);
  if (concept.description !== undefined)
    lines.push(`description: ${yamlScalar(concept.description)}`);
  if (concept.tags !== undefined && concept.tags.length > 0) {
    lines.push(`tags: [${concept.tags.map(yamlScalar).join(', ')}]`);
  }
  if (concept.sources !== undefined && concept.sources.length > 0) {
    lines.push('sources:');
    for (const source of concept.sources) lines.push(`  - ${yamlScalar(source)}`);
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
  return { files, entry: 'index.md' };
}

export const okfExporter: Exporter = {
  format: 'okf',
  render(input) {
    const { files, entry } = okfFiles(asOkf(input, 'okf'));
    return { files, entry, text: files[entry] as string };
  },
};
