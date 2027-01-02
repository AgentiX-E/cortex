/**
 * The ontology reasoning summary as a closed component tree.
 *
 * Class ids, ancestor chains and property ids are model text written by a person and may contain
 * markup characters, so they never enter the tree: the catalogue refuses markup on strings, and a
 * reasoning page that refused to render a class named `a<b` would be a view that cannot show the
 * model it exists for. The tree carries counts and the two verdict badges only; `renderReasoningPage`
 * in `portal.ts` prints the class, ancestor, equivalent, super-property and contradiction lists with
 * `escapeHtml` outside the tree, the same split the question and card pages use.
 */

import { codePointCompare } from '@agentix-e/cortex-core/ontology';

import type { TreeNode } from './components.js';
import type { ReasoningClass, OntologyReasoning } from './reasoning.js';

/** The number of unordered equivalent-class pairs, including pairs named once by one side. */
function equivalencePairCount(classes: readonly ReasoningClass[]): number {
  const pairs = new Set<string>();
  for (const entry of classes) {
    for (const other of entry.equivalents) {
      const key =
        codePointCompare(entry.id, other) <= 0
          ? `${entry.id}\u0000${other}`
          : `${other}\u0000${entry.id}`;
      pairs.add(key);
    }
  }
  return pairs.size;
}

/**
 * The reasoning summary tree: one panel with the class, expression, restriction, individual,
 * property, closure-link, undeclared, equivalent-pair, contradiction, equality-clash,
 * inferred-equality, property-clash, property-violation, literal-fact, literal-violation,
 * cardinality-clash, negative-assertion and negative-literal-assertion counts and two badges
 * naming the cycle and contradiction state (an individual clash, an equality clash, a
 * disjoint-property clash, an asymmetric, irreflexive or negatively denied property violation, a
 * literal denied by a negative literal assertion or a value refused by a zero-cardinality
 * restriction counts as contradicted).
 */
/** The literal fact lines the individual list carries, counted as printed (one per entry). */
function literalFactCount(reasoning: OntologyReasoning): number {
  let count = 0;
  for (const entry of reasoning.individuals) count += entry.literalFacts?.length ?? 0;
  return count;
}

export function reasoningComponent(reasoning: OntologyReasoning): TreeNode {
  const cyclic = reasoning.cyclic.length > 0;
  const contradicted =
    reasoning.contradictions.length > 0 ||
    reasoning.individualContradictions.length > 0 ||
    reasoning.equalityClashes.length > 0 ||
    reasoning.propertyClashes.length > 0 ||
    reasoning.propertyViolations.length > 0 ||
    reasoning.literalViolations.length > 0 ||
    reasoning.cardinalityClashes.length > 0;
  return {
    kind: 'panel',
    props: { title: 'Ontology reasoning' },
    children: [
      { kind: 'metric', props: { label: 'ontology', value: reasoning.id } },
      { kind: 'metric', props: { label: 'classes', value: String(reasoning.classes.length) } },
      {
        kind: 'metric',
        props: { label: 'expressions', value: String(reasoning.expressionCount) },
      },
      {
        kind: 'metric',
        props: { label: 'restrictions', value: String(reasoning.restrictionCount) },
      },
      {
        kind: 'metric',
        props: { label: 'individuals', value: String(reasoning.individuals.length) },
      },
      {
        kind: 'metric',
        props: { label: 'properties', value: String(reasoning.properties.length) },
      },
      { kind: 'metric', props: { label: 'links', value: String(reasoning.links) } },
      {
        kind: 'metric',
        props: { label: 'undeclared', value: String(reasoning.undeclared.length) },
      },
      {
        kind: 'metric',
        props: { label: 'equivalents', value: String(equivalencePairCount(reasoning.classes)) },
      },
      {
        kind: 'metric',
        props: { label: 'contradictions', value: String(reasoning.contradictions.length) },
      },
      {
        kind: 'metric',
        props: { label: 'clashes', value: String(reasoning.equalityClashes.length) },
      },
      {
        kind: 'metric',
        props: { label: 'equalities', value: String(reasoning.inferredEqualities.length) },
      },
      {
        kind: 'metric',
        props: { label: 'property clashes', value: String(reasoning.propertyClashes.length) },
      },
      {
        kind: 'metric',
        props: { label: 'property violations', value: String(reasoning.propertyViolations.length) },
      },
      {
        kind: 'metric',
        props: { label: 'literal facts', value: String(literalFactCount(reasoning)) },
      },
      {
        kind: 'metric',
        props: { label: 'literal violations', value: String(reasoning.literalViolations.length) },
      },
      {
        kind: 'metric',
        props: { label: 'cardinality clashes', value: String(reasoning.cardinalityClashes.length) },
      },
      {
        kind: 'metric',
        props: { label: 'negative assertions', value: String(reasoning.negativeAssertions.length) },
      },
      {
        kind: 'metric',
        props: {
          label: 'negative literal assertions',
          value: String(reasoning.negativeLiteralAssertions.length),
        },
      },
      {
        kind: 'badge',
        props: { text: cyclic ? 'cyclic' : 'closed', tone: cyclic ? 'gap' : 'product' },
      },
      {
        kind: 'badge',
        props: {
          text: contradicted ? 'contradicted' : 'consistent',
          tone: contradicted ? 'gap' : 'product',
        },
      },
    ],
  };
}
