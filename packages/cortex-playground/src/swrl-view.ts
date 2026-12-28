/**
 * The SWRL rule summary as a closed component tree.
 *
 * File names, atom IRIs, variable names and refusal details are source text and may contain
 * markup characters, so they never enter the tree: the tree carries the format id, the syntax
 * name the adapter defines, counts and refusal reasons only; `renderSwrlPage` in `portal.ts`
 * prints every value with `escapeHtml` outside the tree, the same split the RIF page uses.
 */

import type { TreeNode } from './components.js';
import type { SwrlReading } from './swrl.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The rule summary tree: accepted readings show the format id, syntax, rule, atom, named-rule and
 * other-chunk counts plus syntax and rule badges; a refused reading shows the refusal badges
 * alone.
 */
export function swrlComponent(reading: SwrlReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    const atoms = reading.rules.reduce(
      (count, rule) => count + rule.head.length + rule.body.length,
      0,
    );
    const named = reading.rules.filter((rule) => rule.name !== undefined);
    children.push(metric('format', reading.formatId));
    children.push(metric('syntax', reading.syntax ?? 'none'));
    children.push(metric('rules', String(reading.rules.length)));
    children.push(metric('atoms', String(atoms)));
    children.push(metric('named', String(named.length)));
    children.push(metric('other chunks', String(reading.otherChunks)));
    if (reading.syntax !== undefined) children.push(badge(reading.syntax, 'product'));
    if (reading.rules.length === 0) {
      children.push(badge('no rules', 'gap'));
    } else {
      children.push(badge(`${String(reading.rules.length)} rules`, 'product'));
    }
    if (named.length > 0) {
      children.push(badge(`${String(named.length)} named`, 'product'));
    }
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'SWRL rules' }, children };
}
