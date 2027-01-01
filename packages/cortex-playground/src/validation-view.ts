/**
 * The SHACL validation summary as a closed component tree.
 *
 * Focus nodes, paths, values, shape ids and messages are source text that may contain markup
 * characters, so they never enter the tree: the tree carries formats, counts, the conformance
 * verdict and refusal reasons only; `renderValidationPage` in `portal.ts` prints every value with
 * `escapeHtml` outside the tree, the same split the shapes and reasoning pages use.
 */

import type { TreeNode } from './components.js';
import type { BatchValidationReading, ValidationReading } from './validation.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

/**
 * The validation summary tree: an accepted reading shows the two syntaxes, the shape, result,
 * focus-node and unread-predicate counts, the annotation rows when any result carries one, and a
 * verdict badge; a refused reading shows one badge per refusal.
 */
export function validationComponent(reading: ValidationReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    const focusNodes = reading.focusCensus.reduce((sum, row) => sum + row.focus, 0);
    children.push(metric('shapes format', reading.shapesFormat));
    children.push(metric('data format', reading.dataFormat));
    children.push(metric('shapes', String(reading.shapeCount)));
    children.push(metric('results', String(reading.results.length)));
    children.push(metric('focus nodes', String(focusNodes)));
    children.push(metric('unread predicates', String(reading.ignored.length)));
    const annotations = reading.results.reduce(
      (sum, result) => sum + (result.annotations?.length ?? 0),
      0,
    );
    if (annotations > 0) children.push(metric('result annotations', String(annotations)));
    const failures = reading.failures ?? [];
    if (failures.length > 0) children.push(metric('failed checks', String(failures.length)));
    children.push(
      reading.conforms
        ? badge('conforms', 'product')
        : badge(`${String(reading.results.length)} result(s)`, 'gap'),
    );
    if (failures.length > 0) {
      children.push(badge(`${String(failures.length)} check(s) could not run`, 'gap'));
    }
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
  return { kind: 'panel', props: { title: 'SHACL validation' }, children };
}

/**
 * The batch validation summary tree: a shapes-level refusal shows the refusal badges; otherwise
 * the shapes syntax and count, the data-file totals and one badge per data file position carrying
 * only the verdict and the result count. Focus nodes, paths and messages stay outside the tree.
 */
export function batchValidationComponent(reading: BatchValidationReading): TreeNode {
  if (!reading.ok) {
    const refused: TreeNode[] = [badge('refused', 'gap')];
    for (const refusal of reading.refusals) {
      refused.push(badge(`refused: ${refusal.reason}`, 'gap'));
    }
    return { kind: 'panel', props: { title: 'Batch validation' }, children: refused };
  }
  const children: TreeNode[] = [
    metric('shapes format', reading.shapesFormat),
    metric('shapes', String(reading.shapeCount)),
    metric('data files', String(reading.files.length)),
    metric('conformed', String(reading.conformed)),
    metric('refused', String(reading.refused)),
    metric('results', String(reading.results)),
  ];
  reading.files.forEach((file, index) => {
    if (!file.ok) {
      children.push(badge(`file ${String(index + 1)}: refused`, 'gap'));
      return;
    }
    const failed = file.failures?.length ?? 0;
    children.push(
      failed > 0
        ? badge(`file ${String(index + 1)}: ${String(failed)} failed check(s)`, 'gap')
        : file.conforms
          ? badge(`file ${String(index + 1)}: conforms`, 'product')
          : badge(`file ${String(index + 1)}: ${String(file.results.length)} result(s)`, 'gap'),
    );
  });
  return { kind: 'panel', props: { title: 'Batch validation' }, children };
}
