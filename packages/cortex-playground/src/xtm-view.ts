/**
 * The XTM topic map summary as a closed component tree.
 *
 * File names, IRIs, identifiers and refusal details are source text and may contain markup
 * characters, so they never enter the tree: the tree carries the format id, the XTM version name,
 * counts and refusal reasons only; `renderXtmPage` in `portal.ts` prints every value with
 * `escapeHtml` outside the tree, the same split the SWRL page uses.
 */

import type { TreeNode } from './components.js';
import type { XtmReading } from './xtm.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The topic map summary tree: accepted readings show the format id, version, topic, name,
 * occurrence, association and role counts plus other chunks, and version and count badges; a
 * refused reading shows the refusal badges alone.
 */
export function xtmComponent(reading: XtmReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    const names = reading.topics.reduce((count, topic) => count + topic.names.length, 0);
    const occurrences = reading.topics.reduce(
      (count, topic) => count + topic.occurrences.length,
      0,
    );
    const roles = reading.associations.reduce(
      (count, association) => count + association.roles.length,
      0,
    );
    children.push(metric('format', reading.formatId));
    children.push(metric('version', reading.version ?? 'none'));
    children.push(metric('topics', String(reading.topics.length)));
    children.push(metric('associations', String(reading.associations.length)));
    children.push(metric('names', String(names)));
    children.push(metric('occurrences', String(occurrences)));
    children.push(metric('roles', String(roles)));
    children.push(metric('other chunks', String(reading.otherChunks)));
    if (reading.version !== undefined) children.push(badge(reading.version, 'product'));
    if (reading.topics.length === 0) {
      children.push(badge('no topics', 'gap'));
    } else {
      children.push(badge(`${String(reading.topics.length)} topics`, 'product'));
    }
    if (reading.associations.length > 0) {
      children.push(badge(`${String(reading.associations.length)} associations`, 'product'));
    }
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'XTM topic map' }, children };
}
