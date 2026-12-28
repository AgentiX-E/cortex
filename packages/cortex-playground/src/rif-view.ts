/**
 * The RIF rule summary as a closed component tree.
 *
 * File names, prefix IRIs, import locations, variable names and formula terms are source text and
 * may contain markup characters, so they never enter the tree: the tree carries the format id,
 * the syntax name the adapter defines, counts and refusal reasons only; `renderRifPage` in
 * `portal.ts` prints every value with `escapeHtml` outside the tree, the same split the OKF page
 * uses.
 */

import type { TreeNode } from './components.js';
import type { RifReading } from './rif.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The rule summary tree: accepted readings show the format id, syntax, prefix, import, sentence,
 * rule, fact, quantified-sentence and other-chunk counts plus syntax and content badges; a refused
 * reading shows the refusal badges alone.
 */
export function rifComponent(reading: RifReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    const rules = reading.sentences.filter((sentence) => sentence.element === 'rule');
    const facts = reading.sentences.filter((sentence) => sentence.element === 'fact');
    const quantified = reading.sentences.filter((sentence) => sentence.quantifier !== 'none');
    children.push(metric('format', reading.formatId));
    children.push(metric('syntax', reading.syntax ?? 'none'));
    children.push(metric('prefixes', String(reading.prefixes.length)));
    children.push(metric('imports', String(reading.imports.length)));
    children.push(metric('sentences', String(reading.sentences.length)));
    children.push(metric('rules', String(rules.length)));
    children.push(metric('facts', String(facts.length)));
    children.push(metric('quantified', String(quantified.length)));
    children.push(metric('other chunks', String(reading.otherChunks)));
    if (reading.syntax !== undefined) children.push(badge(reading.syntax, 'product'));
    if (reading.sentences.length === 0) {
      children.push(badge('no sentences', 'gap'));
    } else if (quantified.length === 0) {
      children.push(badge('no quantifiers', 'gap'));
    } else {
      children.push(badge(`${String(quantified.length)} quantified`, 'product'));
    }
    if (reading.imports.length > 0) {
      children.push(badge(`${String(reading.imports.length)} imports`, 'product'));
    }
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'RIF rules' }, children };
}
