/**
 * The RuleML summary as a closed component tree.
 *
 * File names, variable names, formula names and refusal details are source text and may contain
 * markup characters, so they never enter the tree: the tree carries the format id, performative
 * names, counts and refusal reasons only; `renderRulemlPage` in `portal.ts` prints every value
 * with `escapeHtml` outside the tree, the same split the Common Logic page uses.
 */

import type { TreeNode } from './components.js';
import type { RulemlPerformativeView, RulemlReading } from './ruleml.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

const PERFORMATIVE_ORDER: readonly RulemlPerformativeView[] = [
  'assert',
  'retract',
  'query',
  'rulebase',
];

/**
 * The RuleML summary tree: an accepted reading shows the format id, block, formula, variable and
 * other-chunk counts, the performatives present and formula badges; a refused reading shows the
 * refusal badges alone.
 */
export function rulemlComponent(reading: RulemlReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    const variables = reading.formulas.reduce(
      (count, formula) => count + formula.variables.length,
      0,
    );
    const present = new Set(reading.formulas.map((formula) => formula.performative));
    children.push(metric('format', reading.formatId));
    children.push(metric('blocks', String(reading.blocks.length)));
    children.push(metric('formulas', String(reading.formulas.length)));
    children.push(metric('variables', String(variables)));
    children.push(metric('other chunks', String(reading.otherChunks)));
    for (const performative of PERFORMATIVE_ORDER) {
      if (present.has(performative)) children.push(badge(performative, 'product'));
    }
    if (reading.formulas.length === 0) {
      children.push(badge('no formulas', 'gap'));
    } else {
      children.push(badge(`${String(reading.formulas.length)} formulas`, 'product'));
    }
    if (reading.blocks.length > 0) {
      children.push(badge(`${String(reading.blocks.length)} blocks`, 'product'));
    }
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'RuleML' }, children };
}
