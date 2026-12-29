/**
 * The BioPAX summary as a closed component tree.
 *
 * File names, IRIs, class names, property terms and refusal details are source text and may
 * contain markup characters, so they never enter the tree: the tree carries the format id, counts
 * and refusal reasons only; `renderBiopaxPage` in `portal.ts` prints every value with `escapeHtml`
 * outside the tree, the same split the Common Logic and XTM pages use.
 */

import type { TreeNode } from './components.js';
import type { BiopaxReading } from './biopax.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The BioPAX summary tree: an accepted reading shows the format id, entity, class, level 2,
 * level 3 and property counts plus other chunks, and level and count badges; a refused reading
 * shows the refusal badges alone.
 */
export function biopaxComponent(reading: BiopaxReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    const level2 = reading.entities.filter((entity) => entity.level === 2).length;
    const level3 = reading.entities.filter((entity) => entity.level === 3).length;
    const classes = reading.entities.reduce((count, entity) => count + entity.classes.length, 0);
    const properties = reading.entities.reduce(
      (count, entity) => count + entity.properties.length,
      0,
    );
    children.push(metric('format', reading.formatId));
    children.push(metric('entities', String(reading.entities.length)));
    children.push(metric('classes', String(classes)));
    children.push(metric('level 2', String(level2)));
    children.push(metric('level 3', String(level3)));
    children.push(metric('properties', String(properties)));
    children.push(metric('other chunks', String(reading.otherChunks)));
    if (reading.entities.length === 0) {
      children.push(badge('no entities', 'gap'));
    } else {
      children.push(badge(`${String(reading.entities.length)} entities`, 'product'));
    }
    if (level2 > 0) children.push(badge('level 2', 'product'));
    if (level3 > 0) children.push(badge('level 3', 'product'));
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'BioPAX pathway' }, children };
}
