/**
 * The wikitext summary as a closed component tree.
 *
 * File names, headings, link targets, template names and refusal details are source text and may
 * contain markup characters, so they never enter the tree: the tree carries the format id, counts,
 * element-kind badges and refusal reasons only; `renderWikitextPage` in `portal.ts` prints every
 * value with `escapeHtml` outside the tree, the same split the RuleML page uses.
 */

import type { TreeNode } from './components.js';
import type { WikitextReading } from './wikitext.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The wikitext summary tree: an accepted reading shows the format id, section, link, template,
 * table and other-chunk counts plus a badge per present element kind; a refused reading shows the
 * refusal badges alone.
 */
export function wikitextComponent(reading: WikitextReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    children.push(metric('format', reading.formatId));
    children.push(metric('sections', String(reading.sections.length)));
    children.push(metric('links', String(reading.links.length)));
    children.push(metric('templates', String(reading.templates.length)));
    children.push(metric('tables', String(reading.tables.length)));
    children.push(metric('other chunks', String(reading.otherChunks)));
    const elements = reading.links.length + reading.templates.length + reading.tables.length;
    if (elements === 0) {
      children.push(badge('no elements', 'gap'));
    } else {
      if (reading.links.length > 0) {
        children.push(badge(`${String(reading.links.length)} links`, 'product'));
      }
      if (reading.templates.length > 0) {
        children.push(badge(`${String(reading.templates.length)} templates`, 'product'));
      }
      if (reading.tables.length > 0) {
        children.push(badge(`${String(reading.tables.length)} tables`, 'product'));
      }
    }
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'Wikitext' }, children };
}
