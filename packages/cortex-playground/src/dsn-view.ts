/**
 * The DSN summary as a closed component tree.
 *
 * File names, section names, keys, values and refusal details are source text and may contain
 * markup characters, so they never enter the tree: the tree carries the format id, counts,
 * syntax-form badges and refusal reasons only; `renderDsnPage` in `portal.ts` prints every value
 * with `escapeHtml` outside the tree. A credential parameter is counted, never valued.
 */

import type { TreeNode } from './components.js';
import type { DsnFormView, DsnReading } from './dsn.js';

function metric(label: string, value: string): TreeNode {
  return { kind: 'metric', props: { label, value } };
}

function badge(text: string, tone: 'product' | 'gap'): TreeNode {
  return { kind: 'badge', props: { text, tone } };
}

const FORM_ORDER: readonly DsnFormView[] = ['uri', 'string', 'ini'];

/**
 * The DSN summary tree: an accepted reading shows the format id, section, parameter, credential
 * and other-chunk counts, a badge per syntax form present and a withheld-credential badge; a
 * refused reading shows the refusal badges alone.
 */
export function dsnComponent(reading: DsnReading): TreeNode {
  const children: TreeNode[] = [];
  if (reading.ok) {
    const secrets = reading.parameters.filter((parameter) => parameter.secret).length;
    const present = new Set(reading.parameters.map((parameter) => parameter.form));
    children.push(metric('format', reading.formatId));
    children.push(metric('sections', String(reading.sections.length)));
    children.push(metric('parameters', String(reading.parameters.length)));
    children.push(metric('credentials', String(secrets)));
    children.push(metric('other chunks', String(reading.otherChunks)));
    for (const form of FORM_ORDER) {
      if (present.has(form)) children.push(badge(form, 'product'));
    }
    if (reading.parameters.length === 0) {
      children.push(badge('no parameters', 'gap'));
    } else {
      children.push(badge(`${String(reading.parameters.length)} parameters`, 'product'));
    }
    if (secrets > 0) {
      children.push(badge(`${String(secrets)} credentials withheld`, 'product'));
    }
  } else {
    children.push(badge('refused', 'gap'));
  }
  for (const refusal of reading.refusals) {
    children.push(badge(`refused: ${refusal.reason}`, 'gap'));
  }
  if (reading.refusals.length === 0) children.push(badge('no refusals', 'product'));
  return { kind: 'panel', props: { title: 'DSN' }, children };
}
