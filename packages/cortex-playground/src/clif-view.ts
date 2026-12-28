/**
 * The Common Logic summary as a closed component tree.
 *
 * File names, text names, imports, variable names and refusal details are source text and may
 * contain markup characters, so they never enter the tree: the tree carries the format id, the
 * dialect name, counts and refusal reasons only; `renderClifPage` in `portal.ts` prints every value
 * with `escapeHtml` outside the tree, the same split the XTM page uses.
 */

import type { TreeNode } from './components.js';
import type { ClifReading } from './clif.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The Common Logic summary tree: accepted readings show the format id, dialect, module, sentence
 * and variable counts plus other chunks, and dialect and count badges; a refused reading shows the
 * refusal badges alone.
 */
export function clifComponent(reading: ClifReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    const variables = reading.sentences.reduce(
      (count, sentence) => count + sentence.variables.length,
      0,
    );
    children.push(metric('format', reading.formatId));
    children.push(metric('syntax', reading.syntax ?? 'none'));
    children.push(metric('modules', String(reading.modules.length)));
    children.push(metric('sentences', String(reading.sentences.length)));
    children.push(metric('variables', String(variables)));
    children.push(metric('other chunks', String(reading.otherChunks)));
    if (reading.syntax !== undefined) children.push(badge(reading.syntax, 'product'));
    if (reading.sentences.length === 0) {
      children.push(badge('no sentences', 'gap'));
    } else {
      children.push(badge(`${String(reading.sentences.length)} sentences`, 'product'));
    }
    if (reading.modules.length > 0) {
      children.push(badge(`${String(reading.modules.length)} modules`, 'product'));
    }
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'Common Logic' }, children };
}
