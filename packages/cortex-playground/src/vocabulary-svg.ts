/**
 * The SKOS concept tree as a server-rendered SVG indented tree.
 *
 * ## What the picture claims and what it does not
 *
 * A vocabulary browser's most-read picture is the hierarchy: which concepts sit under which
 * broader concept, and how deep the scheme runs. This module draws exactly the `broader` edges
 * the reading carries — the same edges the text list below the picture prints — as an indented
 * tree: one row per concept, indented one step per broader hop, with an elbow connector from the
 * parent row. It does not invent a hierarchy from labels, does not pull in a narrower concept the
 * reading omitted, and does not expand a `Collection` (membership is not hierarchy).
 *
 * ## Why an indented tree rather than a column chart
 *
 * A left-to-right column layout grows by a fixed column width per level; a six-level scheme is
 * already 1,200 user units wide and a deep thesaurus is unreadable once the page scales it to the
 * viewport. An indented tree grows by a small indent per level and one row per concept, so the
 * drawing stays readable at any depth, which is how accessibility-support trees (role `tree`) and
 * SKOS browsers such as Skosmos present a hierarchy to a reader.
 *
 * ## Determinism and tied edges
 *
 * Roots, siblings and rows are ordered by label and then by IRI (code point order), so the same
 * reading always draws the same tree. A concept with a resolved broader parent is never a root,
 * however early its own label sorts: roots are the concepts with no parent in this reading, and a
 * concept reachable through more than one broader parent is placed once, under the first parent
 * the traversal reaches, with every later edge to it counted as a skipped link rather than drawn
 * twice. A cycle has no root: its first concept in order starts a tree of its own, so the cycle's
 * members are still placed and the closing edge is counted as skipped instead of looping.
 *
 * ## Caps
 *
 * At most {@link MAX_TREE_CONCEPTS} concepts are placed; every further concept — whether past the
 * cap or unreachable because a row's subtree was cut at the cap — is counted in `truncated` and
 * stated in the caption and the description. A diagram is never presented as the whole scheme
 * when it is not.
 */

import { codePointCompare } from '@agentix-e/cortex-core/ontology';

import type { VocabularyConcept, VocabularyReading } from './vocabulary.js';
import { escapeHtml } from './components.js';
import { fitText, localName, numberText, svgDocument } from './svg.js';

/** The most concepts one tree draws; the rest are counted in `truncated`. */
export const MAX_TREE_CONCEPTS = 48;

const PAD = 10;
const INDENT = 18;
const ROW = 22;
const NODE_HEIGHT = 16;
const NODE_WIDTH = 200;
const LABEL_WIDTH = NODE_WIDTH - 10;

/** The projection of one vocabulary reading into the tree drawing. */
export type VocabularyTreeView = {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
  readonly placed: number;
  readonly total: number;
  readonly truncated: number;
  readonly roots: number;
  readonly maxDepth: number;
  readonly skippedLinks: number;
  readonly unresolvedParents: number;
  readonly caption: string;
};

const labelOf = (concept: VocabularyConcept): string =>
  concept.prefLabel ?? concept.notation ?? localName(concept.iri);

const compareConcepts = (a: VocabularyConcept, b: VocabularyConcept): number => {
  const byLabel = codePointCompare(labelOf(a), labelOf(b));
  if (byLabel !== 0) return byLabel;
  return codePointCompare(a.iri, b.iri);
};

/**
 * Project one vocabulary reading into an indented-tree SVG, or `undefined` when there is no
 * concept to draw (a refused upload, or a reading with no concepts).
 */
export function vocabularyTreeSvg(reading: VocabularyReading): VocabularyTreeView | undefined {
  if (!reading.ok || reading.concepts.length === 0) return undefined;

  const byIri = new Map(reading.concepts.map((concept) => [concept.iri, concept]));
  const children = new Map<string, string[]>();
  for (const concept of reading.concepts) children.set(concept.iri, []);
  const parented = new Set<string>();
  let skippedLinks = 0;
  let unresolvedParents = 0;
  for (const concept of reading.concepts) {
    for (const parent of concept.broader) {
      if (parent === concept.iri) {
        skippedLinks += 1;
        continue;
      }
      if (!byIri.has(parent)) {
        unresolvedParents += 1;
        continue;
      }
      parented.add(concept.iri);
      const siblings = children.get(parent) as string[];
      if (siblings.includes(concept.iri)) continue;
      siblings.push(concept.iri);
    }
  }
  for (const siblings of children.values()) {
    siblings.sort((a, b) =>
      compareConcepts(byIri.get(a) as VocabularyConcept, byIri.get(b) as VocabularyConcept),
    );
  }

  const ordered = [...reading.concepts].sort(compareConcepts);
  const visited = new Set<string>();
  const rows: { concept: VocabularyConcept; depth: number; parentRow: number | undefined }[] = [];
  let maxDepth = 0;
  let roots = 0;

  const visit = (iri: string, depth: number, parentRow: number | undefined): void => {
    if (rows.length >= MAX_TREE_CONCEPTS) return;
    if (visited.has(iri)) {
      skippedLinks += 1;
      return;
    }
    visited.add(iri);
    const row = rows.length;
    rows.push({ concept: byIri.get(iri) as VocabularyConcept, depth, parentRow });
    if (depth > maxDepth) maxDepth = depth;
    for (const child of children.get(iri) as string[]) visit(child, depth + 1, row);
  };

  const start = (concept: VocabularyConcept): void => {
    roots += 1;
    visit(concept.iri, 0, undefined);
  };
  // A concept with a parent in this reading is never a root, however early its label sorts;
  // only concepts with no resolved parent start a tree.
  for (const concept of ordered) {
    if (rows.length >= MAX_TREE_CONCEPTS) break;
    if (visited.has(concept.iri) || parented.has(concept.iri)) continue;
    start(concept);
  }
  // Whatever is still unplaced has no root of its own — a broader cycle, or a subtree hanging
  // off one: its first concept in order starts a tree so its members are still drawn.
  for (const concept of ordered) {
    if (rows.length >= MAX_TREE_CONCEPTS) break;
    if (visited.has(concept.iri)) continue;
    start(concept);
  }

  const width = PAD * 2 + maxDepth * INDENT + NODE_WIDTH;
  const height = PAD * 2 + rows.length * ROW;

  const edges: string[] = [];
  const nodes: string[] = [];
  for (const [index, placed] of rows.entries()) {
    const x = PAD + placed.depth * INDENT;
    const y = PAD + index * ROW;
    if (placed.parentRow !== undefined) {
      const parent = rows[placed.parentRow] as (typeof rows)[number];
      const px = PAD + parent.depth * INDENT;
      const py = PAD + placed.parentRow * ROW;
      edges.push(
        `<path class="pg-svg-edge" d="M${numberText(px + 6)} ${numberText(py + NODE_HEIGHT)} ` +
          `V${numberText(y + NODE_HEIGHT / 2)} H${numberText(x)}"/>`,
      );
    }
    const label = labelOf(placed.concept);
    const deprecated = placed.concept.deprecated ? ' pg-svg-node-deprecated' : '';
    nodes.push(
      `<g class="pg-svg-node${deprecated}">` +
        `<title>${escapeHtml(placed.concept.iri)} — ${escapeHtml(label)}</title>` +
        `<rect x="${numberText(x)}" y="${numberText(y)}" width="${numberText(NODE_WIDTH)}" ` +
        `height="${numberText(NODE_HEIGHT)}" rx="3"/>` +
        `<text x="${numberText(x + 5)}" y="${numberText(y + 12)}">${escapeHtml(fitText(label, LABEL_WIDTH))}</text>` +
        '</g>',
    );
  }

  const placed = rows.length;
  const total = reading.concepts.length;
  const truncated = total - placed;
  const parts = [
    `Concept tree: ${String(placed)} of ${String(total)} concept(s) placed in ${String(roots)} root(s), depth ${String(maxDepth)}.`,
  ];
  if (truncated > 0)
    parts.push(
      `${String(truncated)} concept(s) omitted (the diagram holds ${String(MAX_TREE_CONCEPTS)}).`,
    );
  if (skippedLinks > 0) parts.push(`${String(skippedLinks)} parent link(s) not drawn.`);
  if (unresolvedParents > 0) {
    parts.push(`${String(unresolvedParents)} broader reference(s) outside this reading.`);
  }
  const caption = parts.join(' ');

  const svg = svgDocument({
    id: 'skos-tree',
    title: 'SKOS concept tree',
    description: caption,
    width,
    height,
    body: edges.join('') + nodes.join(''),
  });
  return {
    svg,
    width,
    height,
    placed,
    total,
    truncated,
    roots,
    maxDepth,
    skippedLinks,
    unresolvedParents,
    caption,
  };
}
