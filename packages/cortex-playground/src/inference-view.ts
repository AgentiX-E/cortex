/**
 * The SHACL 1.2 inference summary as a closed component tree.
 *
 * Rule ids, focus nodes and triples are source text that may contain markup characters, so they
 * never enter the tree: the tree carries the two syntaxes, the counts of rules, layers, inferred,
 * derived and temporary triples and the failure count, plus verdict badges; `renderInferencePage`
 * in `portal.ts` prints every rule, triple and failure with `escapeHtml` outside the tree, the same
 * split the validation and shapes pages use.
 */

import type { TreeNode } from './components.js';
import type { InferenceReading } from './inference.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The inference summary tree: an accepted reading shows the formats and the rule, layer, inferred,
 * derived, temporary and failure counts; a refused reading shows one badge per refusal.
 */
export function inferenceComponent(reading: InferenceReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    children.push(metric('shapes format', reading.shapesFormat));
    children.push(metric('data format', reading.dataFormat));
    children.push(metric('rules', String(reading.ruleCount)));
    children.push(metric('rule sets', String(reading.ruleSetCount)));
    children.push(metric('layers', String(reading.layers.length)));
    children.push(metric('inferred triples', String(reading.inferred.length)));
    children.push(metric('derived triples', String(reading.derived.length)));
    children.push(metric('temporary triples', String(reading.temporary.length)));
    children.push(metric('applications', String(reading.applications.length)));
    children.push(metric('failures', String(reading.failures.length)));
    children.push(metric('unread predicates', String(reading.ignored.length)));
    children.push(
      reading.failures.length === 0
        ? badge('no failed checks', 'product')
        : badge(`${String(reading.failures.length)} failed check(s)`, 'gap'),
    );
    children.push(
      reading.ignored.length === 0
        ? badge('every shape predicate read', 'product')
        : badge(`${String(reading.ignored.length)} unread shape predicate(s)`, 'gap'),
    );
  } else {
    children.push(badge('refused', 'gap'));
    for (const refusal of reading.refusals) {
      children.push(badge(`refused: ${refusal.reason}`, 'gap'));
    }
  }
  return { kind: 'panel', props: { title: 'SHACL 1.2 inference rules' }, children };
}
