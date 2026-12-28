/**
 * The OKF concept summary as a closed component tree.
 *
 * Concept types, titles, tags, sources and link targets are source text written by a person and
 * may contain markup characters, so they never enter the tree: the tree carries the format id,
 * the type and trust tier names the adapter defines, counts and refusal reasons only;
 * `renderOkfPage` in `portal.ts` prints every value with `escapeHtml` outside the tree, the same
 * split the reasoning page uses.
 */

import type { TreeNode } from './components.js';
import type { OkfConceptView, OkfReading } from './okf.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The type as it may enter the tree. A type is free-form source text, so a type carrying `<` or
 * `>` (which the catalogue refuses on strings) is summarised as `unprintable type`; the card still
 * prints the actual type escaped as text.
 */
function typeSummary(concept: OkfConceptView | undefined): string {
  if (concept === undefined) return 'none';
  return /[<>]/.test(concept.type) ? 'unprintable type' : concept.type;
}

/**
 * The concept summary tree: accepted readings show the format id, concept type (or none), trust
 * tier, source, section, link and other-chunk counts plus a trust badge and refusal badges; a
 * refused reading shows the refusal badges alone.
 */
export function okfComponent(reading: OkfReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    const concept = reading.concept;
    children.push(metric('format', reading.formatId));
    children.push(metric('type', typeSummary(concept)));
    children.push(metric('trust tier', concept === undefined ? 'none' : concept.trustTier));
    children.push(metric('sources', String(reading.sources.length)));
    children.push(metric('sections', String(reading.sections.length)));
    const links = reading.sections.reduce((total, section) => total + section.links.length, 0);
    children.push(metric('links', String(links)));
    children.push(metric('other chunks', String(reading.otherChunks)));
    if (concept === undefined) {
      children.push(badge('no concept', 'gap'));
    } else if (concept.trustTier === 'unverified') {
      children.push(badge('unverified trust', 'gap'));
    } else {
      children.push(badge(concept.trustTier, 'product'));
    }
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'OKF concept' }, children };
}
